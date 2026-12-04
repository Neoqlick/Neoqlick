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
import { refusedImage } from './swipe-refused-image.js';
import {
  COPY_REASONS,
  hidesCopies,
  isSameImage,
  KEPT_REJECT_REASON,
  REFUSED_PENDING_REASON,
  uploadsToday,
} from './swipe-photo.rules.js';
import {
  MAX_ALBUM_PHOTOS,
  HIDE_AT_ONCE,
  MAX_PHOTOS,
  SWIPE_TERMS_VERSION,
  UPLOADS_PER_DAY,
} from './swipe.schemas.js';

/** Other people's copies listed in one case for the team. */
const COPIES_PER_CASE = 20;

/** What a transaction that decided a case leaves to do after it commits. */
export interface Settled {
  /** Files to delete (the rows that were rejected or deleted had them). */
  storageKeys: string[];
  /** The photo became REJECTED in this transaction (its owner is told). */
  rejected: boolean;
  /** The perceptual hash added to `SwipeBlockedHash`, if any (so an accepted appeal can unblock it). */
  blockedHash: string | null;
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
  /** `removedKey`: the file of the photo this one replaced, to remove after the commit (null: it is kept for the team). */
  | { kind: 'done'; photo: SwipePhoto; removedKey: string | null }
  | { kind: 'not-allowed'; profile: SwipeProfile | null }
  | { kind: 'blocked' }
  | { kind: 'full'; limit: number; inAlbum: boolean }
  | { kind: 'limit' }
  | { kind: 'image' }
  /** `replaces` is not a live photo with the old mark any more: 409 `PHOTO_CHANGED`. */
  | { kind: 'changed' }
  /** `replaces` is not the caller's photo, or does not exist: 404. */
  | { kind: 'gone' };

export type MoveResult =
  | { kind: 'done'; photo: SwipePhoto }
  | { kind: 'gone' }
  | { kind: 'full'; limit: number; inAlbum: boolean }
  | { kind: 'highlight-not-allowed' };

export type DeleteResult = { kind: 'gone' } | { kind: 'kept' } | { kind: 'deleted'; key: string };

export type PublishResult = 'published' | 'changed' | 'case' | 'deleted' | 'gone';

/** What the job that settles the old PENDING photos did, for the caller to finish after the commit. */
export interface PendingSettled {
  live: number;
  hidden: number;
  /** Files of the rows it rejected (to delete). */
  storageKeys: string[];
  /** The owners of the rows it rejected (to tell). */
  rejectedOwners: string[];
}

/** The owner's account rows and profile, then the photo: the standard lock order. */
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
 * The owner's deletion of one of their locked photos: a PENDING or LIVE one with no open case goes
 * at once (its file's key is returned, to remove after the commit); one that is HIDDEN or REJECTED,
 * or has an open case, is kept for the team (null) and taken away from everybody else.
 */
async function dropOwnPhoto(tx: Db, photo: SwipePhoto, now: Date): Promise<string | null> {
  const keep =
    photo.status === 'HIDDEN' || photo.status === 'REJECTED' || (await hasOpenCase(tx, [photo.id]));
  if (!keep) {
    await tx.swipePhoto.delete({ where: { id: photo.id } });
    return photo.storageKey;
  }
  await tx.swipePhoto.update({
    where: { id: photo.id },
    data: {
      deletedAt: now,
      ...(photo.status === 'REJECTED' ? {} : { status: 'HIDDEN' }),
      // Read under the lock: a report that hid it first makes this false, and it keeps refusing.
      deletedLive: photo.status === 'LIVE',
    },
  });
  return null;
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

/**
 * The reason of a MINOR or NON_CONSENSUAL case about the photo, open or acted on (a dismissed one is
 * none). Removing such a photo always
 * blocks its image: nothing is looked at before it is published, so another account could put it up.
 */
async function graveReason(tx: Db, photoId: string): Promise<SwipeReportReason | null> {
  const where = { photoId, reason: { in: [...COPY_REASONS] } };
  const report = await tx.swipeReport.findFirst({
    where: { ...where, status: { in: ['OPEN', 'ACTIONED'] } },
    select: { reason: true },
  });
  if (report) return report.reason;
  const request = await tx.swipeTakedown.findFirst({
    where: { ...where, status: { in: ['OPEN', 'REMOVED'] } },
    select: { reason: true },
  });
  return request?.reason ?? null;
}

/** The owner's other photos that show the same image (deleted ones too). */
async function copiesOf(tx: Db, photo: SwipePhoto): Promise<SwipePhoto[]> {
  const others = await tx.swipePhoto.findMany({
    where: { ownerId: photo.ownerId, id: { not: photo.id } },
  });
  return others.filter((other) => isSameImage(other.hash, photo.hash));
}

/** Hides a photo that is LIVE, or an old one still PENDING (and its copies, for the reasons that do): written with the case. */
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
 * the group's kind, its copies) comes back, always to LIVE (nothing is approved any more), unless
 * the team holds it or another case that hides still does. A photo its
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
      await tx.swipePhoto.update({ where: { id: one.id }, data: { status: 'LIVE' } });
    }
  }
}

/**
 * A decision against an image covers its group, whoever deleted what: the copies that are HIDDEN
 * are held by the team (no closing brings them back) and, with the image blocked, the PENDING and
 * LIVE ones are hidden and held too. `self` holds the photo itself. `removedAt`: the team removes
 * the photo, so without a block the owner's own copies of one deleted while LIVE are held.
 */
async function holdGroup(
  tx: Db,
  photo: SwipePhoto,
  options: { self: boolean; hideCopies: boolean; removedAt: Date | null },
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
  if (options.removedAt && !options.hideCopies && photo.deletedLive) {
    await holdOwnCopies(tx, photo, options.removedAt);
  }
}

/**
 * The team removes a photo its owner deleted while it was LIVE (`deletedLive`) without blocking the
 * image: the owner's own live copies of it, photos and Flashes within the group's distance, are
 * hidden and held for the team to decide, as the group's are with a block. Never other people's.
 * The Flashes are taken by id under the owner's profile lock, which the Flash transactions take too
 * (as `FOR SHARE` or `FOR UPDATE`), so they never cross this one.
 */
async function holdOwnCopies(tx: Db, photo: SwipePhoto, now: Date): Promise<void> {
  const copies = (await copiesOf(tx, photo))
    .filter((one) => !one.deletedAt && (one.status === 'LIVE' || one.status === 'PENDING'))
    .map((one) => one.id);
  if (copies.length > 0) {
    await tx.swipePhoto.updateMany({
      where: { id: { in: copies } },
      data: { status: 'HIDDEN', hiddenByTeam: true },
    });
  }
  const live = await tx.swipeFlash.findMany({
    where: { ownerId: photo.ownerId, status: 'LIVE', expiresAt: { gt: now } },
    select: { id: true, hash: true },
    orderBy: { id: 'asc' },
  });
  const ids = live.filter((flash) => isSameImage(flash.hash, photo.hash)).map((flash) => flash.id);
  if (ids.length === 0) return;
  await tx.$queryRaw`SELECT id FROM swipe_flashes WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`;
  await tx.swipeFlash.updateMany({
    where: { id: { in: ids }, status: 'LIVE', expiresAt: { gt: now } },
    data: { status: 'HIDDEN', hiddenCause: 'TEAM' },
  });
}

async function settle(
  tx: Db,
  photo: SwipePhoto | null,
  outcome: CaseOutcome,
  byId: string,
  now: Date,
): Promise<Settled> {
  const settled: Settled = { storageKeys: [], rejected: false, blockedHash: null };
  if (!photo) return settled;
  if (outcome.kind === 'restore') {
    await restore(tx, photo, settled, outcome);
    return settled;
  }
  const blockReason =
    outcome.kind === 'remove' ? (outcome.blockReason ?? (await graveReason(tx, photo.id))) : null;
  if (outcome.kind === 'remove' || photo.deletedAt) {
    // Removed by the decision, or deleted by its owner while a decision was waiting: it goes.
    const reason = outcome.kind === 'remove' ? outcome.reason : 'Deleted by its owner';
    const key = await rejectRow(tx, photo, reason, byId, now);
    if (key) {
      settled.storageKeys.push(key);
      settled.rejected = outcome.kind === 'remove';
    }
    if (blockReason) {
      await tx.swipeBlockedHash.upsert({
        where: { hash: photo.hash },
        create: { hash: photo.hash, reason: blockReason },
        update: {},
      });
      settled.blockedHash = photo.hash;
    }
  }
  await holdGroup(tx, photo, {
    self: outcome.kind === 'keep' && !photo.deletedAt,
    hideCopies: blockReason !== null,
    removedAt: outcome.kind === 'remove' ? now : null,
  });
  return settled;
}

@Injectable()
export class SwipePhotoRepository {
  private readonly logger = new Logger(SwipePhotoRepository.name);

  constructor(private readonly prisma: PrismaService) {}

  // ---- Upload, move, delete (the owner) ----------------------------------------------------------

  /**
   * A cheap read of what can refuse an upload (an inactive account, a shared suspension, an open
   * MINOR report, no room, the day's limit), so that nothing is processed or written for one that
   * will be refused. The first three are read together and before the image is looked at: they
   * answer the same, at the same point, so that none can be told from the others. The decisive read
   * is the transaction's.
   */
  async refusalBefore(
    ownerId: string,
    inAlbum: boolean,
    now: Date,
    replaces?: string,
  ): Promise<Extract<UploadResult, { kind: 'blocked' | 'full' | 'limit' }> | null> {
    const [user, shared, minor] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: ownerId }, select: { isActive: true } }),
      this.prisma.adultSuspension.count({ where: { userId: ownerId, ...activeWhere(now) } }),
      this.prisma.swipeReport.count({ where: { reportedId: ownerId, ...minorOpenWhere(now) } }),
    ]);
    if (!user?.isActive || shared > 0 || minor > 0) return { kind: 'blocked' };
    // A replacement takes the album of the photo it replaces, and that photo is left out of the room
    // count. One that is not the caller's is left to the transaction, which answers it.
    const old = replaces
      ? await this.prisma.swipePhoto.findFirst({
          where: { id: replaces, ownerId },
          select: { id: true, inAlbum: true },
        })
      : null;
    const album = old ? old.inAlbum : inAlbum;
    const limit = album ? MAX_ALBUM_PHOTOS : MAX_PHOTOS;
    const active = await this.prisma.swipePhoto.count({
      where: {
        ownerId,
        inAlbum: album,
        status: { in: ['PENDING', 'LIVE'] },
        ...(old ? { id: { not: old.id } } : {}),
      },
    });
    if (active >= limit) return { kind: 'full', limit, inAlbum: album };
    const profile = await this.prisma.swipeProfile.findUnique({
      where: { userId: ownerId },
      select: { uploadsToday: true, uploadsSince: true },
    });
    const today = uploadsToday(profile?.uploadsToday ?? null, profile?.uploadsSince ?? null, now);
    return today.count >= UPLOADS_PER_DAY ? { kind: 'limit' } : null;
  }

  /**
   * One upload, in the standard lock order: the account's row, the profile (`FOR UPDATE`), and then
   * everything it decides on, read again: active account, terms, suspension (own and shared), an
   * open MINOR report about the person, a nickname, room, the day's uploads (the profile's counter:
   * deleting a photo gives nothing back) and the image against the hashes that refuse it. The photo
   * is LIVE at once and the counter is written with it. Nothing it refuses has written anything.
   *
   * With `replaces` the old photo is locked right after the owner's rows (the standard order) and
   * read again: one that is not the caller's or does not exist is `gone`; one that is deleted, not
   * LIVE or without the old mark is `changed`. The new image goes through the refused-image rule
   * first, the room check leaves the old photo out, and the new photo takes its album and its
   * pinned state. Then the old photo goes by the rule of `deletePhoto`: removed at once, or kept
   * hidden for the team when a case is open about it. Two replaces of one photo are serialised by
   * the owner's lock and the second finds it gone or changed. A refusal leaves it as it was.
   */
  createPhoto(
    input: {
      ownerId: string;
      data: Omit<Prisma.SwipePhotoUncheckedCreateInput, 'ownerId'>;
      hash: string;
      inAlbum: boolean;
      replaces?: string;
    },
    now: Date,
  ): Promise<UploadResult> {
    const { ownerId } = input;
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
      if (!user?.isActive || shared > 0 || minor > 0 || !profile.nickname) {
        return { kind: 'blocked' };
      }
      let old: SwipePhoto | null = null;
      if (input.replaces) {
        old = await lockPhoto(tx, input.replaces, ownerId);
        if (!old) return { kind: 'gone' };
        if (old.deletedAt || old.status !== 'LIVE' || !old.watermarked) return { kind: 'changed' };
        if (await refusedImage(tx, ownerId, input.hash)) return { kind: 'image' };
      }
      const inAlbum = old ? old.inAlbum : input.inAlbum;
      const limit = inAlbum ? MAX_ALBUM_PHOTOS : MAX_PHOTOS;
      const active = await tx.swipePhoto.count({
        where: {
          ownerId,
          inAlbum,
          status: { in: ['PENDING', 'LIVE'] },
          ...(old ? { id: { not: old.id } } : {}),
        },
      });
      if (active >= limit) return { kind: 'full', limit, inAlbum };
      const today = uploadsToday(profile.uploadsToday, profile.uploadsSince, now);
      if (today.count >= UPLOADS_PER_DAY) return { kind: 'limit' };
      if (!old && (await refusedImage(tx, ownerId, input.hash))) return { kind: 'image' };
      const photo = await tx.swipePhoto.create({
        data: {
          ...input.data,
          inAlbum,
          ownerId,
          status: 'LIVE',
          highlight: old?.highlight ?? false,
        },
      });
      const removedKey = old ? await dropOwnPhoto(tx, old, now) : null;
      // Raw on purpose: the ORM would also write `updated_at`, and a profile nobody edits would keep
      // for good a time that says when a photo was last uploaded (as Now's counter).
      await tx.$executeRaw`UPDATE swipe_profiles
        SET uploads_today = ${today.count + 1},
            uploads_since = ${today.since ?? now}::timestamptz
        WHERE user_id = ${ownerId}::uuid`;
      return { kind: 'done', photo, removedKey };
    });
  }

  /** Nulls the upload counters that are over 24 hours old: a counter, not a history. */
  async clearOldUploadCounters(before: Date): Promise<number> {
    // Raw for the same reason as the count: `updated_at` must not say that a photo was uploaded.
    return this.prisma.$executeRaw`UPDATE swipe_profiles
      SET uploads_today = NULL, uploads_since = NULL
      WHERE uploads_since < ${before}::timestamptz`;
  }

  /**
   * Settles the photos still PENDING (made by the API before this one, inserted by it during the
   * deploy, or by a rolled-back one), each under the owner's locks and read again there: a photo
   * with an open case that hides becomes HIDDEN (closing it restores it), one whose image is refused becomes
   * REJECTED (file and owner for the caller), the rest become LIVE, with a conditional update.
   */
  async settlePending(now: Date): Promise<PendingSettled> {
    const due = await this.prisma.swipePhoto.findMany({
      where: { status: 'PENDING', deletedAt: null },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, ownerId: true },
      take: 200,
    });
    const result: PendingSettled = { live: 0, hidden: 0, storageKeys: [], rejectedOwners: [] };
    for (const { id, ownerId } of due) {
      try {
        const outcome = await this.prisma.$transaction(async (tx) => {
          if (!(await lockOwner(tx, ownerId))) return null;
          const photo = await lockPhoto(tx, id, ownerId);
          if (!photo || photo.status !== 'PENDING' || photo.deletedAt) return null;
          // A case that hides (or one of the group's kind about a copy) hides it, and closing it
          // brings it back; one that never hid (SPAM, HARASSMENT, ILLEGAL, OTHER) leaves it LIVE as it
          // leaves any LIVE photo, since closing that one would bring nothing back.
          if (await heldByCase(tx, photo)) {
            await tx.swipePhoto.updateMany({
              where: { id, status: 'PENDING' },
              data: { status: 'HIDDEN' },
            });
            return { kind: 'hidden' as const };
          }
          if (await refusedImage(tx, ownerId, photo.hash)) {
            const key = await rejectRow(tx, photo, REFUSED_PENDING_REASON, null, now);
            return { kind: 'rejected' as const, key };
          }
          await tx.swipePhoto.updateMany({
            where: { id, status: 'PENDING' },
            data: { status: 'LIVE' },
          });
          return { kind: 'live' as const };
        });
        if (outcome?.kind === 'live') result.live += 1;
        if (outcome?.kind === 'hidden') result.hidden += 1;
        if (outcome?.kind === 'rejected') {
          if (outcome.key) result.storageKeys.push(outcome.key);
          result.rejectedOwners.push(ownerId);
        }
      } catch (error) {
        // One row that fails never stops the others: the next run takes it again.
        this.logger.error(`Swipe pending photo ${id} not settled: ${String(error)}`);
      }
    }
    return result;
  }

  /**
   * Moves one of the owner's photos into/out of the album and/or toggles its highlight flag
   * (Destacada: only a LIVE album photo may be highlighted; leaving the album clears
   * `highlight`).
   */
  movePhoto(
    ownerId: string,
    photoId: string,
    input: { album?: boolean; highlight?: boolean },
  ): Promise<MoveResult> {
    return this.prisma.$transaction(async (tx): Promise<MoveResult> => {
      if (!(await lockOwner(tx, ownerId))) return { kind: 'gone' };
      const photo = await lockPhoto(tx, photoId, ownerId);
      if (!photo || photo.deletedAt) return { kind: 'gone' };
      const nextAlbum = input.album ?? photo.inAlbum;
      if (nextAlbum !== photo.inAlbum && (photo.status === 'PENDING' || photo.status === 'LIVE')) {
        const limit = nextAlbum ? MAX_ALBUM_PHOTOS : MAX_PHOTOS;
        const active = await tx.swipePhoto.count({
          where: { ownerId, inAlbum: nextAlbum, status: { in: ['PENDING', 'LIVE'] } },
        });
        if (active >= limit) return { kind: 'full', limit, inAlbum: nextAlbum };
      }
      const nextHighlight =
        input.highlight !== undefined ? input.highlight : nextAlbum ? photo.highlight : false;
      if (nextHighlight && (!nextAlbum || photo.status !== 'LIVE')) {
        return { kind: 'highlight-not-allowed' };
      }
      if (nextAlbum === photo.inAlbum && nextHighlight === photo.highlight) {
        return { kind: 'done', photo };
      }
      return {
        kind: 'done',
        photo: await tx.swipePhoto.update({
          where: { id: photoId },
          data: { inAlbum: nextAlbum, highlight: nextHighlight },
        }),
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
      const key = await dropOwnPhoto(tx, photo, now);
      return key === null ? { kind: 'kept' } : { kind: 'deleted', key };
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
   * The report of a photo, in one transaction in the standard lock order: the pair's lock, the two
   * accounts, the owner's profile, the photo. It is read again (still there, the owner's, not
   * REJECTED, not deleted), and the report, the pair's row (`reportedAt`, nothing else of the row
   * moves) and the hide, with the owner's copies for MINOR and NON_CONSENSUAL, are written together.
   * Null when the photo or an account is gone.
   */
  reportPhoto(
    data: Prisma.SwipeReportUncheckedCreateInput & { reporterId: string; photoId: string },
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
   * Decides a report: closes it and does `outcome` to its photo, in one transaction in the standard lock order (the pair, the accounts, the owner's profile, the photo, then the report). Null when it is
   * no longer open.
   */
  decideReport(
    report: { id: string; reporterId: string | null; reportedId: string; photoId: string | null },
    status: Exclude<SwipeReportStatus, 'OPEN'>,
    outcome: CaseOutcome,
    byId: string,
    now: Date,
  ): Promise<Settled | null> {
    return this.prisma.$transaction(async (tx) => {
      if (report.reporterId) await lockPair(tx, report.reporterId, report.reportedId);
      if (!(await lockOwner(tx, report.reportedId, report.reporterId ?? report.reportedId))) {
        return null;
      }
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
   * The team publishes a HIDDEN photo, once, as the person saw it (`seen`): it needs no open case
   * about it, nor a MINOR or NON_CONSENSUAL one about its copies; one its owner deleted is never
   * published, and no other state is (nothing waits for approval:).
   */
  publishPhoto(
    seen: { id: string; status: SwipePhoto['status']; reviewedAt: Date | null },
    byId: string,
    now: Date,
  ): Promise<PublishResult> {
    return this.underLock<PublishResult>(seen.id, 'gone', async (tx, photo) => {
      if (photo.deletedAt) return 'deleted';
      if (
        photo.status !== 'HIDDEN' ||
        photo.status !== seen.status ||
        photo.reviewedAt?.getTime() !== seen.reviewedAt?.getTime()
      ) {
        return 'changed';
      }
      // A photo with a case open about it (or a copy's) is not published.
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
      const settled: Settled = { storageKeys: [], rejected: false, blockedHash: null };
      const block = blockReason ?? (await graveReason(tx, photo.id));
      const key = await rejectRow(tx, photo, reason, byId, now);
      if (key) {
        settled.storageKeys.push(key);
        settled.rejected = true;
      }
      if (block) {
        await tx.swipeBlockedHash.upsert({
          where: { hash: photo.hash },
          create: { hash: photo.hash, reason: block },
          update: {},
        });
        settled.blockedHash = photo.hash;
      }
      await holdGroup(tx, photo, { self: false, hideCopies: block !== null, removedAt: now });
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
