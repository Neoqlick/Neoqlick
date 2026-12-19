import type { SwipePhotoStatus } from '../../generated/prisma/client.js';
import type { Db } from '../adult/adult-app-store.js';
import { isSameImage } from './swipe-image.js';
import { isToldHeld } from './swipe-flash.rules.js';
import { COPY_REASONS } from './swipe-photo.rules.js';
import { HIDE_AT_ONCE } from './swipe.schemas.js';

/** An open report or removal request of MINOR or NON_CONSENSUAL (the group's kind) about the row. */
const OPEN_MN = {
  OR: [
    { reports: { some: { status: 'OPEN' as const, reason: { in: [...COPY_REASONS] } } } },
    { takedowns: { some: { status: 'OPEN' as const, reason: { in: [...COPY_REASONS] } } } },
  ],
};

const near = <T extends { hash: string }>(
  hash: string | readonly string[],
  others: readonly T[],
): T[] => {
  const hashes = typeof hash === 'string' ? [hash] : hash;
  return others.filter((other) => hashes.some((one) => isSameImage(one, other.hash)));
};

/**
 * The single rule of the refused image: the one function behind
 * `createPhoto`, `settlePending` and a Flash's publish, read with `db` (the transaction that holds
 * the uploader's locks, or the pool for an early refusal). An upload within 6 bits of any of these
 * is refused:
 *
 * - a: a blocked image, everybody;
 * - b: the uploader's own photo `HIDDEN` or `REJECTED`, or their own Flash `HIDDEN`, `REMOVED` or
 *   `HELD` with a cause their list shows (they were told, or can see it);
 * - c: the uploader's own, in any status, with an open MINOR or NON_CONSENSUAL case;
 * - d: anybody's photo `HIDDEN` (or `REJECTED` by the retention of the 30 days, undecided), or Flash in
 *   any status, with an open MINOR or NON_CONSENSUAL case;
 * - e: instead of b, a photo its owner deleted and the team keeps is accepted only when the owner
 *   deleted it while it was LIVE (`deletedLive`) and it is still just that: the team does not hold
 *   it, nobody decided against it, no case that hides is open about it, and none of the group's
 *   kind is open on its group. Rows that were not LIVE when deleted keep refusing, and so do old rows.
 *
 * `hash` may be several fingerprints (a Flash's original and the ones of its final picture): the
 * tables are read once and the picture is refused when any of them matches.
 *
 * So an own image that is only reported (and not by MINOR or NON_CONSENSUAL) is accepted: nobody
 * told the author anything.
 */
export async function refusedImage(
  db: Db,
  uploaderId: string,
  hash: string | readonly string[],
): Promise<boolean> {
  const blocked = await db.swipeBlockedHash.findMany({ select: { hash: true } });
  if (near(hash, blocked).length > 0) return true;

  // c and d, photos: a case of the group's kind about a photo of the uploader (any status) or about a
  // hidden photo of anybody (`REJECTED` by the retention keeps its case: nobody decided it). The
  // filter is in the query: only these rows are read.
  const refusing = await db.swipePhoto.findMany({
    where: {
      AND: [OPEN_MN, { OR: [{ ownerId: uploaderId }, { status: { in: ['HIDDEN', 'REJECTED'] } }] }],
    },
    select: { hash: true, ownerId: true },
  });
  const ownCasePhotos = refusing.filter((photo) => photo.ownerId === uploaderId);
  if (near(hash, refusing).length > 0) return true;
  // c and d, Flashes: any status, anybody's.
  const caseFlashes = await db.swipeFlash.findMany({
    where: { ...OPEN_MN },
    select: { hash: true, ownerId: true },
  });
  if (near(hash, caseFlashes).length > 0) return true;

  // b, Flashes: the author's own, hidden, removed or held in a way their list shows.
  const ownFlashes = await db.swipeFlash.findMany({
    where: { ownerId: uploaderId, status: { in: ['HIDDEN', 'REMOVED', 'HELD'] } },
    select: { hash: true, status: true, hiddenCause: true },
  });
  const told = ownFlashes.filter(
    (flash) => flash.status !== 'HELD' || isToldHeld(flash.hiddenCause),
  );
  if (near(hash, told).length > 0) return true;

  // b and e, photos: the uploader's own HIDDEN or REJECTED.
  const ownPhotos = await db.swipePhoto.findMany({
    where: { ownerId: uploaderId, status: { in: ['HIDDEN', 'REJECTED'] } },
    select: {
      id: true,
      hash: true,
      status: true,
      deletedAt: true,
      deletedLive: true,
      hiddenByTeam: true,
    },
  });
  // Everything of the uploader's that has an open case of the group's kind: the group of a row.
  const groupCases = [...ownCasePhotos, ...caseFlashes.filter((f) => f.ownerId === uploaderId)];
  for (const row of near(hash, ownPhotos)) {
    if (!(await keptButAccepted(db, row, groupCases))) return true;
  }
  return false;
}

interface OwnRow {
  id: string;
  hash: string;
  status: SwipePhotoStatus;
  deletedAt: Date | null;
  deletedLive: boolean;
  hiddenByTeam: boolean;
}

/** Row e: the photo was deleted while LIVE and nothing but a case that never hid is about it. */
async function keptButAccepted(
  db: Db,
  row: OwnRow,
  groupCases: readonly { hash: string }[],
): Promise<boolean> {
  if (!row.deletedAt || !row.deletedLive || row.status !== 'HIDDEN' || row.hiddenByTeam) {
    return false;
  }
  if (near(row.hash, groupCases).length > 0) return false;
  const about = { photoId: row.id };
  const hiding = await db.swipeReport.count({
    where: { ...about, status: 'OPEN', reason: { in: [...HIDE_AT_ONCE] } },
  });
  const requests = await db.swipeTakedown.count({ where: { ...about, status: 'OPEN' } });
  const decided =
    (await db.swipeReport.count({ where: { ...about, status: 'ACTIONED' } })) +
    (await db.swipeTakedown.count({ where: { ...about, status: 'REMOVED' } }));
  return hiding + requests + decided === 0;
}
