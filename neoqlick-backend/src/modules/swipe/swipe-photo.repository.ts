import { Injectable, Logger } from '@nestjs/common';
import type {
  Prisma,
  SwipePhoto,
  SwipeProfile,
  SwipeReport,
  SwipeReportReason,
  SwipeReportStatus,
  SwipeTakedown,
  SwipeTakedownStatus,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { Db } from '../adult/adult-app-store.js';
import { activeWhere } from '../adult/adult.repository.js';
import { lockAccounts, lockPair } from '../adult/pair-lock.js';
import { isSuspended } from './swipe-allowed.js';
import { SAME_IMAGE_DISTANCE } from './swipe-image.js';
import { minorOpenWhere } from './swipe-flash.repository.js';
import {
  COPY_REASONS,
  hidesCopies,
  isRefusedImage,
  isSameImage,
  KEPT_REJECT_REASON,
} from './swipe-photo.rules.js';
import {
  MAX_ALBUM_PHOTOS,
  HIDE_AT_ONCE,
  MAX_PHOTOS,
  SWIPE_TERMS_VERSION,
  UPLOADS_PER_DAY,
} from './swipe.schemas.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Other people's copies listed in one case for the team. */
const COPIES_PER_CASE = 20;

/** What a transaction that decided a case leaves to do after it commits. */
export interface Settled {
  /** Files to delete (the rows that were rejected or deleted had them). */
  storageKeys: string[];
  /** The photo became REJECTED in this transaction (its owner is told). */
  rejected: boolean;
}

/** What the team's decision does to the photo of a case. */
export type CaseOutcome =
  /**
   * Nothing wrong. Only a closed case that hides (`hiding`: a report of a reason that hides at once,
   * any removal request) brings a photo back, and its copies only when it is of the group's kind.
   */
  | { kind: 'restore'; hiding: boolean; group: boolean }
  | { kind: 'keep' }
  | { kind: 'remove'; reason: string; blockReason: SwipeReportReason | null };

export type UploadResult =
  | { kind: 'done'; photo: SwipePhoto }
  | { kind: 'not-allowed'; profile: SwipeProfile | null }
  | { kind: 'blocked' }
  | { kind: 'unverified' }
  | { kind: 'full'; limit: number }
  | { kind: 'limit' }
  | { kind: 'image' };

export type MoveResult =
  { kind: 'done'; photo: SwipePhoto } | { kind: 'gone' } | { kind: 'full'; limit: number };

export type DeleteResult = { kind: 'gone' } | { kind: 'kept' } | { kind: 'deleted'; key: string };

export type PublishResult = 'published' | 'changed' | 'case' | 'deleted' | 'gone';

/** The owner's account rows and profile, then the photo: steps 2 to 4 of 6.2's lock order. */
async function lockOwner(tx: Db, ownerId: string, other: string = ownerId): Promise<boolean> {
  if (!(await lockAccounts(tx, ownerId, other))) return false;
  await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${ownerId}::uuid FOR UPDATE`;
  return true;
}

async function lockPhoto(tx: Db, photoId: string, ownerId: string): Promise<SwipePhoto | null> {
  const rows = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM swipe_photos WHERE id = ${photoId}::uuid AND owner_id = ${ownerId}::uuid FOR UPDATE`;
  return rows.length > 0 ? tx.swipePhoto.findUnique({ where: { id: photoId } }) : null;
}

/**
 * A report or a removal request about any of these photos is open: `any`, one that hides (a report
 * of MINOR, NON_CONSENSUAL or STOLEN, any request) or one of the group's kind (MINOR,
 * NON_CONSENSUAL).
 */
async function hasOpenCase(
  tx: Db,
  photoIds: string[],
  scope: 'any' | 'hiding' | 'group' = 'any',
): Promise<boolean> {
  if (photoIds.length === 0) return false;
  const open = { photoId: { in: photoIds }, status: 'OPEN' as const };
  const reports = await tx.swipeReport.count({
    where: {
      ...open,
      ...(scope === 'any'
        ? {}
        : { reason: { in: [...(scope === 'hiding' ? HIDE_AT_ONCE : COPY_REASONS)] } }),
    },
  });
  const takedowns = await tx.swipeTakedown.count({
    where: { ...open, ...(scope === 'group' ? { reason: { in: [...COPY_REASONS] } } : {}) },
  });
  return reports + takedowns > 0;
}

/** The owner's other photos that show the same image (deleted ones too). */
async function copiesOf(tx: Db, photo: SwipePhoto): Promise<SwipePhoto[]> {
  const others = await tx.swipePhoto.findMany({
    where: { ownerId: photo.ownerId, id: { not: photo.id } },
  });
  return others.filter((other) => isSameImage(other.hash, photo.hash));
}

/** Hides a photo that is PENDING or LIVE (and its copies, for the reasons that do): written with the case. */
async function hideForCase(tx: Db, photo: SwipePhoto, withCopies: boolean): Promise<void> {
  const people = withCopies ? [photo, ...(await copiesOf(tx, photo))] : [photo];
  const ids = people
    .filter((one) => !one.deletedAt && (one.status === 'LIVE' || one.status === 'PENDING'))
    .map((one) => one.id);
  if (ids.length === 0) return;
  await tx.swipePhoto.updateMany({ where: { id: { in: ids } }, data: { status: 'HIDDEN' } });
}

/** Rejects a photo for good; its file is the caller's to delete once the transaction commits. */
async function rejectRow(
  tx: Db,
  photo: SwipePhoto,
  reason: string,
  byId: string | null,
  now: Date,
): Promise<string | null> {
  if (photo.status === 'REJECTED') {
    // The job ended its file already: a person's decision makes the row one that stays.
    if (byId && photo.rejectReason === KEPT_REJECT_REASON) {
      await tx.swipePhoto.update({
        where: { id: photo.id },
        data: { rejectReason: reason, reviewedById: byId, reviewedAt: now },
      });
    }
    return null;
  }
  await tx.swipePhoto.update({
    where: { id: photo.id },
    data: {
      status: 'REJECTED',
      rejectReason: reason,
      ...(byId ? { reviewedById: byId, reviewedAt: now } : {}),
    },
  });
  return photo.storageKey;
}

/**
 * A case is open about the photo (one that hides; `any` kind for a photo its owner deleted, which is
 * only kept for them), or the group's kind is about one of its copies.
 */
async function heldByCase(tx: Db, photo: SwipePhoto): Promise<boolean> {
  if (await hasOpenCase(tx, [photo.id], photo.deletedAt ? 'any' : 'hiding')) return true;
  const copies = await copiesOf(tx, photo);
  return hasOpenCase(
    tx,
    copies.map((copy) => copy.id),
    'group',
  );
}

/**
 * What a decision with no action does: if the case it closes hides, the photo (and, for a case of
 * the group's kind, its copies) comes back to what it earned, LIVE if a person approved it and
 * PENDING otherwise, unless the team holds it or another case that hides still does. A photo its
 * owner deleted goes for good instead, and so does the row a rejection left after its 30 days.
 * A case that never hid (SPAM, HARASSMENT, ILLEGAL, OTHER) brings nothing back, and lets go of the
 * photo itself when its owner deleted it and nothing else is left to decide.
 */
async function restore(
  tx: Db,
  photo: SwipePhoto,
  settled: Settled,
  closed: { hiding: boolean; group: boolean },
): Promise<void> {
  const people = closed.hiding && closed.group ? [photo, ...(await copiesOf(tx, photo))] : [photo];
  for (const one of people) {
    if (!closed.hiding && !one.deletedAt) continue;
    const kept30 =
      one.status === 'REJECTED' && !!one.deletedAt && one.rejectReason === KEPT_REJECT_REASON;
    const comesBack = one.status === 'HIDDEN' && !one.hiddenByTeam;
    if ((!kept30 && !comesBack) || (await heldByCase(tx, one))) continue;
    if (one.deletedAt) {
      await tx.swipePhoto.delete({ where: { id: one.id } });
      settled.storageKeys.push(one.storageKey);
    } else {
      await tx.swipePhoto.update({
        where: { id: one.id },
        data: { status: one.reviewedAt ? 'LIVE' : 'PENDING' },
      });
    }
  }
}

/**
 * A decision against an image covers its group, whoever deleted what: the copies that are HIDDEN
 * are held by the team (no closing brings them back) and, with the image blocked, the PENDING and
 * LIVE ones are hidden and held too. `self` holds the photo itself.
 */
async function holdGroup(
  tx: Db,
  photo: SwipePhoto,
  options: { self: boolean; hideCopies: boolean },
): Promise<void> {
  const copies = await copiesOf(tx, photo);
  const held = [...(options.self ? [photo] : []), ...copies]
    .filter((one) => one.status === 'HIDDEN')
    .map((one) => one.id);
  if (held.length > 0) {
    await tx.swipePhoto.updateMany({ where: { id: { in: held } }, data: { hiddenByTeam: true } });
  }
  const shown = copies
    .filter((one) => !one.deletedAt && (one.status === 'LIVE' || one.status === 'PENDING'))
    .map((one) => one.id);
  if (options.hideCopies && shown.length > 0) {
    await tx.swipePhoto.updateMany({
      where: { id: { in: shown } },
      data: { status: 'HIDDEN', hiddenByTeam: true },
    });
  }
}

async function settle(
  tx: Db,
  photo: SwipePhoto | null,
  outcome: CaseOutcome,
  byId: string,
  now: Date,
): Promise<Settled> {
  const settled: Settled = { storageKeys: [], rejected: false };
  if (!photo) return settled;
  if (outcome.kind === 'restore') {
    await restore(tx, photo, settled, outcome);
    return settled;
  }
  if (outcome.kind === 'remove' || photo.deletedAt) {
    // Removed by the decision, or deleted by its owner while a decision was waiting: it goes.
    const reason = outcome.kind === 'remove' ? outcome.reason : 'Deleted by its owner';
    const key = await rejectRow(tx, photo, reason, byId, now);
    if (key) {
      settled.storageKeys.push(key);
      settled.rejected = outcome.kind === 'remove';
    }
    if (outcome.kind === 'remove' && outcome.blockReason) {
      await tx.swipeBlockedHash.upsert({
        where: { hash: photo.hash },
        create: { hash: photo.hash, reason: outcome.blockReason },
        update: {},
      });
    }
  }
  await holdGroup(tx, photo, {
    self: outcome.kind === 'keep' && !photo.deletedAt,
    hideCopies: outcome.kind === 'remove' && !!outcome.blockReason,
  });
  return settled;
}

@Injectable()
export class SwipePhotoRepository {
  private readonly logger = new Logger(SwipePhotoRepository.name);

  constructor(private readonly prisma: PrismaService) {}

  // ---- Upload, move, delete (the owner) ----------------------------------------------------------

  /**
   * A cheap read of what can refuse an upload (an open MINOR report, no room, the day's limit), so
   * that nothing is processed or written for one that will be refused. The decisive read is the
   * transaction's.
   */
  async refusalBefore(
    ownerId: string,
    inAlbum: boolean,
    now: Date,
  ): Promise<Extract<UploadResult, { kind: 'blocked' | 'full' | 'limit' }> | null> {
    const minor = await this.prisma.swipeReport.count({
      where: { reportedId: ownerId, ...minorOpenWhere(now) },
    });
    if (minor > 0) return { kind: 'blocked' };
    const limit = inAlbum ? MAX_ALBUM_PHOTOS : MAX_PHOTOS;
    const active = await this.prisma.swipePhoto.count({
      where: { ownerId, inAlbum, status: { in: ['PENDING', 'LIVE'] } },
    });
    if (active >= limit) return { kind: 'full', limit };
    const today = await this.prisma.swipePhoto.count({
      where: { ownerId, createdAt: { gte: new Date(now.getTime() - DAY_MS) } },
    });
    return today >= UPLOADS_PER_DAY ? { kind: 'limit' } : null;
  }

  /**
   * One upload, in the order of 6.2: the account's row, the profile (`FOR UPDATE`), and then
   * everything it decides on, read again: active account, terms, suspension (own and shared),
   * verification, an open MINOR report about the person, room, the day's uploads (the
   * kept photos still count: deleting them gives nothing back) and the image against the hashes that refuse it. Nothing it
   * refuses has written anything.
   */
  createPhoto(
    input: {
      ownerId: string;
      data: Omit<Prisma.SwipePhotoUncheckedCreateInput, 'ownerId'>;
      hash: string;
      inAlbum: boolean;
    },
    now: Date,
  ): Promise<UploadResult> {
    const { ownerId, inAlbum } = input;
    return this.prisma.$transaction(async (tx): Promise<UploadResult> => {
      if (!(await lockOwner(tx, ownerId))) return { kind: 'blocked' };
      const user = await tx.user.findUnique({ where: { id: ownerId }, select: { isActive: true } });
      const profile = await tx.swipeProfile.findUnique({ where: { userId: ownerId } });
      if (!profile || profile.termsVersion !== SWIPE_TERMS_VERSION || isSuspended(profile, now)) {
        return { kind: 'not-allowed', profile };
      }
      const shared = await tx.adultSuspension.count({
        where: { userId: ownerId, ...activeWhere(now) },
      });
      const minor = await tx.swipeReport.count({
        where: { reportedId: ownerId, ...minorOpenWhere(now) },
      });
      if (!user?.isActive || shared > 0 || minor > 0) return { kind: 'blocked' };
      const verification = await tx.adultVerification.findUnique({
        where: { userId: ownerId },
        select: { status: true },
      });
      if (verification?.status !== 'APPROVED' || !profile.nickname) return { kind: 'unverified' };
      const limit = inAlbum ? MAX_ALBUM_PHOTOS : MAX_PHOTOS;
      const active = await tx.swipePhoto.count({
        where: { ownerId, inAlbum, status: { in: ['PENDING', 'LIVE'] } },
      });
      if (active >= limit) return { kind: 'full', limit };
      const today = await tx.swipePhoto.count({
        where: { ownerId, createdAt: { gte: new Date(now.getTime() - DAY_MS) } },
      });
      if (today >= UPLOADS_PER_DAY) return { kind: 'limit' };
      const [own, withCases, blocked] = [
        await tx.swipePhoto.findMany({
          where: { ownerId, status: { in: ['HIDDEN', 'REJECTED'] } },
          select: { hash: true },
        }),
        await tx.swipePhoto.findMany({
          where: {
            status: 'HIDDEN',
            OR: [
              { reports: { some: { status: 'OPEN', reason: { in: [...COPY_REASONS] } } } },
              { takedowns: { some: { status: 'OPEN', reason: { in: [...COPY_REASONS] } } } },
            ],
          },
          select: { hash: true },
        }),
        await tx.swipeBlockedHash.findMany({ select: { hash: true } }),
      ];
      const refused = isRefusedImage(input.hash, {
        own: own.map((row) => row.hash),
        openCases: withCases.map((row) => row.hash),
        blocked: blocked.map((row) => row.hash),
      });
      if (refused) return { kind: 'image' };
      return {
        kind: 'done',
        photo: await tx.swipePhoto.create({ data: { ...input.data, ownerId } }),
      };
    });
  }

  /** Moves one of the owner's photos into or out of the album (the room is counted under the lock). */
  movePhoto(ownerId: string, photoId: string, inAlbum: boolean): Promise<MoveResult> {
    return this.prisma.$transaction(async (tx): Promise<MoveResult> => {
      if (!(await lockOwner(tx, ownerId))) return { kind: 'gone' };
      const photo = await lockPhoto(tx, photoId, ownerId);
      if (!photo || photo.deletedAt) return { kind: 'gone' };
      if (photo.inAlbum === inAlbum) return { kind: 'done', photo };
      if (photo.status === 'PENDING' || photo.status === 'LIVE') {
        const limit = inAlbum ? MAX_ALBUM_PHOTOS : MAX_PHOTOS;
        const active = await tx.swipePhoto.count({
          where: { ownerId, inAlbum, status: { in: ['PENDING', 'LIVE'] } },
        });
        if (active >= limit) return { kind: 'full', limit };
      }
      return {
        kind: 'done',
        photo: await tx.swipePhoto.update({ where: { id: photoId }, data: { inAlbum } }),
      };
    });
  }

  /**
   * Deletes one of the owner's photos. A PENDING or LIVE one with no open case goes at once, with
   * its file (`deleted`, the key to remove after the commit). One that is HIDDEN or REJECTED, or
   * that has an open case, is taken away from its owner and everybody and kept for the team
   * (`kept`): a LIVE or PENDING one becomes HIDDEN, so no reader of live photos ever sees it.
   */
  deletePhoto(ownerId: string, photoId: string, now: Date): Promise<DeleteResult> {
    return this.prisma.$transaction(async (tx): Promise<DeleteResult> => {
      if (!(await lockOwner(tx, ownerId))) return { kind: 'gone' };
      const photo = await lockPhoto(tx, photoId, ownerId);
      if (!photo || photo.deletedAt) return { kind: 'gone' };
      const keep =
        photo.status === 'HIDDEN' ||
        photo.status === 'REJECTED' ||
        (await hasOpenCase(tx, [photo.id]));
      if (!keep) {
        await tx.swipePhoto.delete({ where: { id: photo.id } });
        return { kind: 'deleted', key: photo.storageKey };
      }
      await tx.swipePhoto.update({
        where: { id: photo.id },
        data: { deletedAt: now, ...(photo.status === 'REJECTED' ? {} : { status: 'HIDDEN' }) },
      });
      return { kind: 'kept' };
    });
  }

  /**
   * The kept photos whose 30 days are over: the file goes and the row becomes REJECTED with its hash
   * (the owner still cannot upload the image again). Each one under its own locks. Returns the files.
   */
  async purgeKept(before: Date, now: Date): Promise<string[]> {
    const due = await this.prisma.swipePhoto.findMany({
      where: { deletedAt: { lte: before }, status: { not: 'REJECTED' } },
      orderBy: [{ deletedAt: 'asc' }, { id: 'asc' }],
      select: { id: true, ownerId: true },
      take: 200,
    });
    const keys: string[] = [];
    for (const { id, ownerId } of due) {
      try {
        const key = await this.prisma.$transaction(async (tx) => {
          if (!(await lockOwner(tx, ownerId))) return null;
          const photo = await lockPhoto(tx, id, ownerId);
          if (!photo?.deletedAt || photo.deletedAt > before) return null;
          return rejectRow(tx, photo, KEPT_REJECT_REASON, null, now);
        });
        if (key) keys.push(key);
      } catch (error) {
        // One row that fails never stops the others: the next run takes it again.
        this.logger.error(`Swipe kept photo ${id} not ended: ${String(error)}`);
      }
    }
    return keys;
  }

  // ---- Reports and removal requests ---------------------------------------------------------------

  /**
   * The report of a photo, in one transaction in the order of 6.2: the pair's lock, the two
   * accounts, the owner's profile, the photo. It is read again (still there, the owner's, not
   * REJECTED, not deleted), and the report, the pair's row (`reportedAt`, nothing else of the row
   * moves) and the hide, with the owner's copies for MINOR and NON_CONSENSUAL, are written together.
   * Null when the photo or an account is gone.
   */
  reportPhoto(
    data: Prisma.SwipeReportUncheckedCreateInput & { photoId: string },
    hide: boolean,
  ): Promise<SwipeReport | null> {
    const { reporterId, reportedId: ownerId, photoId } = data;
    const now = data.createdAt instanceof Date ? data.createdAt : new Date();
    return this.prisma.$transaction(async (tx) => {
      await lockPair(tx, reporterId, ownerId);
      if (!(await lockOwner(tx, ownerId, reporterId))) return null;
      const photo = await lockPhoto(tx, photoId, ownerId);
      if (!photo || photo.status === 'REJECTED' || photo.deletedAt) return null;
      const report = await tx.swipeReport.create({ data });
      await tx.swipePersonVote.createMany({
        data: [{ voterId: reporterId, ownerId, like: false, synthetic: true, createdAt: now }],
        skipDuplicates: true,
      });
      await tx.swipePersonVote.updateMany({
        where: { voterId: reporterId, ownerId, reportedAt: null },
        data: { reportedAt: now },
      });
      if (hide) await hideForCase(tx, photo, hidesCopies(data.reason));
      return report;
    });
  }

  /**
   * A removal request about a photo: the request and the hide (at once, with the owner's copies for
   * MINOR and NON_CONSENSUAL) in one transaction, under the owner's locks. A photo that went since
   * the caller found it leaves the request without one.
   */
  createTakedown(
    data: Omit<Prisma.SwipeTakedownUncheckedCreateInput, 'photoId'>,
    photo: { id: string; ownerId: string } | null,
  ): Promise<SwipeTakedown> {
    return this.prisma.$transaction(async (tx) => {
      const locked =
        photo && (await lockOwner(tx, photo.ownerId))
          ? await lockPhoto(tx, photo.id, photo.ownerId)
          : null;
      const request = await tx.swipeTakedown.create({
        data: { ...data, photoId: locked?.id ?? null },
      });
      if (locked) await hideForCase(tx, locked, hidesCopies(data.reason));
      return request;
    });
  }

  /**
   * Decides a report: closes it and does `outcome` to its photo, in one transaction in the order of
   * 6.2 (the pair, the accounts, the owner's profile, the photo, then the report). Null when it is
   * no longer open.
   */
  decideReport(
    report: { id: string; reporterId: string; reportedId: string; photoId: string | null },
    status: Exclude<SwipeReportStatus, 'OPEN'>,
    outcome: CaseOutcome,
    byId: string,
    now: Date,
  ): Promise<Settled | null> {
    return this.prisma.$transaction(async (tx) => {
      await lockPair(tx, report.reporterId, report.reportedId);
      if (!(await lockOwner(tx, report.reportedId, report.reporterId))) return null;
      const photo = report.photoId ? await lockPhoto(tx, report.photoId, report.reportedId) : null;
      const { count } = await tx.swipeReport.updateMany({
        where: { id: report.id, status: 'OPEN' },
        data: { status, reviewedById: byId, reviewedAt: now },
      });
      if (count === 0) return null;
      return settle(tx, photo, outcome, byId, now);
    });
  }

  /** Decides a removal request the same way (the owner's locks, then the photo, then the request). */
  decideTakedown(
    request: { id: string; photoId: string | null },
    status: Exclude<SwipeTakedownStatus, 'OPEN'>,
    response: string | null,
    outcome: CaseOutcome,
    byId: string,
    now: Date,
  ): Promise<Settled | null> {
    return this.prisma.$transaction(async (tx) => {
      const found = request.photoId
        ? await tx.swipePhoto.findUnique({
            where: { id: request.photoId },
            select: { ownerId: true },
          })
        : null;
      const photo =
        found && (await lockOwner(tx, found.ownerId))
          ? await lockPhoto(tx, request.photoId as string, found.ownerId)
          : null;
      const { count } = await tx.swipeTakedown.updateMany({
        where: { id: request.id, status: 'OPEN' },
        data: { status, response, reviewedById: byId, reviewedAt: now },
      });
      if (count === 0) return null;
      return settle(tx, photo, outcome, byId, now);
    });
  }

  // ---- The team's own hands ----------------------------------------------------------------------

  /** Runs `work` on the photo under the owner's locks; false when it is gone. */
  private async underLock<T>(
    photoId: string,
    gone: T,
    work: (tx: Db, photo: SwipePhoto) => Promise<T>,
  ): Promise<T> {
    const found = await this.prisma.swipePhoto.findUnique({
      where: { id: photoId },
      select: { ownerId: true },
    });
    if (!found) return gone;
    return this.prisma.$transaction(async (tx) => {
      if (!(await lockOwner(tx, found.ownerId))) return gone;
      const photo = await lockPhoto(tx, photoId, found.ownerId);
      return photo ? work(tx, photo) : gone;
    });
  }

  /**
   * The team publishes a PENDING or HIDDEN photo, once, as the person saw it (`seen`). A HIDDEN one
   * needs no open case about it, nor a MINOR or NON_CONSENSUAL one about its copies; one its owner
   * deleted is never published.
   */
  publishPhoto(
    seen: { id: string; status: SwipePhoto['status']; reviewedAt: Date | null },
    byId: string,
    now: Date,
  ): Promise<PublishResult> {
    return this.underLock<PublishResult>(seen.id, 'gone', async (tx, photo) => {
      if (photo.deletedAt) return 'deleted';
      if (
        photo.status !== seen.status ||
        photo.reviewedAt?.getTime() !== seen.reviewedAt?.getTime()
      ) {
        return 'changed';
      }
      // Whatever it is now, a photo with a case open about it (or a copy's) is not published: the
      // API before this one left PENDING photos with open reports.
      const copies = await copiesOf(tx, photo);
      const open =
        (await hasOpenCase(tx, [photo.id])) ||
        (await hasOpenCase(
          tx,
          copies.map((copy) => copy.id),
          'group',
        ));
      if (open) return 'case';
      await tx.swipePhoto.update({
        where: { id: photo.id },
        data: {
          status: 'LIVE',
          rejectReason: null,
          reviewedById: byId,
          reviewedAt: now,
          hiddenByTeam: false,
        },
      });
      return 'published';
    });
  }

  /** The team hides a LIVE photo for now: only the team brings it back. True when it was hidden. */
  hidePhoto(photoId: string, review: { byId: string; at: Date } | null): Promise<boolean> {
    return this.underLock(photoId, false, async (tx, photo) => {
      if (photo.status !== 'LIVE' || photo.deletedAt) return false;
      await tx.swipePhoto.update({
        where: { id: photo.id },
        data: {
          status: 'HIDDEN',
          hiddenByTeam: true,
          ...(review ? { reviewedById: review.byId, reviewedAt: review.at } : {}),
        },
      });
      return true;
    });
  }

  /**
   * The team rejects a photo for good (with `blockReason`, its image too). Null when the photo is
   * gone; otherwise what to do after the commit.
   */
  rejectPhoto(
    photoId: string,
    reason: string,
    blockReason: SwipeReportReason | null,
    byId: string,
    now: Date,
  ): Promise<Settled | null> {
    return this.underLock<Settled | null>(photoId, null, async (tx, photo) => {
      const settled: Settled = { storageKeys: [], rejected: false };
      const key = await rejectRow(tx, photo, reason, byId, now);
      if (key) {
        settled.storageKeys.push(key);
        settled.rejected = true;
      }
      if (blockReason) {
        await tx.swipeBlockedHash.upsert({
          where: { hash: photo.hash },
          create: { hash: photo.hash, reason: blockReason },
          update: {},
        });
      }
      await holdGroup(tx, photo, { self: false, hideCopies: blockReason !== null });
      return settled;
    });
  }

  // ---- What the team sees ------------------------------------------------------------------------

  /**
   * Other people's photos that show the same image as the photos of these cases (the owner's own
   * copies are hidden with it): listed in the case for the team.
   */
  async copiesByOthers(photoIds: string[]) {
    const map = new Map<
      string,
      {
        id: string;
        ref: string;
        status: string;
        deletedAt: Date | null;
        owner: { id: string; nickname: string | null };
      }[]
    >();
    if (photoIds.length === 0) return map;
    const rows = await this.prisma.$queryRaw<
      {
        source: string;
        id: string;
        ref: string;
        status: string;
        deletedAt: Date | null;
        ownerId: string;
        nickname: string | null;
      }[]
    >`
      SELECT * FROM (
        SELECT c.id AS source, p.id, p.ref, p.status::text AS status, p.deleted_at AS "deletedAt",
          p.owner_id AS "ownerId", sp.nickname, p.created_at,
          ROW_NUMBER() OVER (PARTITION BY c.id ORDER BY p.created_at DESC, p.id) AS n
        FROM swipe_photos c
        JOIN swipe_photos p ON p.owner_id <> c.owner_id
          AND bit_count(('x' || c.hash)::bit(64) # ('x' || p.hash)::bit(64)) <= ${SAME_IMAGE_DISTANCE}
        LEFT JOIN swipe_profiles sp ON sp.user_id = p.owner_id
        WHERE c.id = ANY(${photoIds}::uuid[])
      ) found
      WHERE n <= ${COPIES_PER_CASE}
      ORDER BY created_at DESC, id`;
    for (const row of rows) {
      const list = map.get(row.source) ?? [];
      list.push({
        id: row.id,
        ref: row.ref,
        status: row.status,
        deletedAt: row.deletedAt,
        owner: { id: row.ownerId, nickname: row.nickname },
      });
      map.set(row.source, list);
    }
    return map;
  }
}
