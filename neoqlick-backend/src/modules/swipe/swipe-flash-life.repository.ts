import { Injectable } from '@nestjs/common';
import type { Prisma, SwipeFlash } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { activeWhere } from '../adult/adult.repository.js';
import { isSuspended } from './swipe-allowed.js';
import {
  authorSees,
  fileMayGo,
  FLASH_HELD_TERM_MS,
  FLASH_ROW_KEEP_MS,
  planEnd,
  planHold,
  planRelease,
  rowMayGo,
  type EndTrigger,
  type FlashChange,
  type FlashFacts,
} from './swipe-flash.rules.js';
import { notSuspended } from './swipe.repository.js';
import { endsIntoArchive } from './swipe-archive.rules.js';
import { SwipeArchiveRepository } from './swipe-archive.repository.js';
import { isKept, letGo } from './swipe-flash-keep.js';
import {
  listedViewerWhere,
  matchedBranch,
  ownLiveFlashWhere,
  restBranch,
  viewableFlashWhere,
  type CircleViewer,
} from './swipe-flash.viewable.js';
import { viewerRef, type ReactionKind } from './swipe-flash-view.rules.js';
import { PLACE_SELECT } from './swipe-places.view.js';
import {
  mentionedIds,
  mentionStanding,
  stickersView,
  type StickerView,
} from './swipe-flash-stickers.view.js';

type Db = PrismaService | Prisma.TransactionClient;

/** What can happen to a Flash under its lock. Every one leaves the file to `fileMayGo`. */
export type FlashStep =
  | { kind: 'END'; trigger: EndTrigger; authorId?: string }
  /** The standing end: only if the owner has really lost standing, read under the locks. */
  | { kind: 'LOST_STANDING' }
  /** `HELD` to `EXPIRED` at the end of its term. */
  | { kind: 'RELEASE' }
  /** A `HELD` Flash with no case and no term gets the 30 days, so no file waits for ever. */
  | { kind: 'TERM' }
  /** No status change: only the file, if it may go now. */
  | { kind: 'FILE' }
  /** The row itself, 30 days after the end. */
  | { kind: 'ROW' }
  /**
   * The author takes an ended Flash out of their archive and every Destacado: through
   * the same locks and the same file rules as deleting a Flash, so a case that needs the file keeps it.
   */
  | { kind: 'UNARCHIVE'; authorId: string };

export interface Settled {
  /** False when the Flash is gone, belongs to someone else, or another worker holds its lock. */
  found: boolean;
  /** The status changed, the term was set, the key was cleared or the row was deleted. */
  changed: boolean;
  status: FlashFacts['status'] | null;
  /** The key whose row has just been cleared and whose file must now be removed. */
  removeKey: string | null;
  /** Covers' own files cleared in the same transaction: removed after the commit as well. */
  coverKeys: string[];
  /** The bytes just saved to the archive (the capacity's remembered figure takes them). */
  archivedBytes: number;
}

const NOTHING: Settled = {
  found: false,
  changed: false,
  status: null,
  removeKey: null,
  coverKeys: [],
  archivedBytes: 0,
};

/** A Flash in the tray: no author, no file, no time of a view (the service turns `createdAt` into hours). */
export interface TrayFlashRow {
  id: string;
  viewMode: 'WINDOW' | 'ONCE';
  seen: boolean;
  createdAt: Date;
}

/** One person of the tray, grouped by author here: the author's id never leaves the repository. */
export interface TrayPersonRow {
  nickname: string | null;
  verified: boolean;
  fromMatch: boolean;
  photoId: string | null;
  /** Oldest first, all of them. */
  flashes: TrayFlashRow[];
}

const asFacts = (flash: SwipeFlash): FlashFacts => flash;

/** No report and no takedown about the Flash is open: what its plan needs to act on a file or a row. */
const noOpenCase = {
  reports: { none: { status: 'OPEN' } },
  takedowns: { none: { status: 'OPEN' } },
} as const satisfies Prisma.SwipeFlashWhereInput;

/**
 * The life of a Flash after it is published: the author's list, the circles, and every transition
 * and job. The lock order is the one of the whole feature: the owner's
 * account row, the owner's Swipe profile, then the Flash.
 */
@Injectable()
export class SwipeFlashLifeRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly archive: SwipeArchiveRepository,
  ) {}

  // ---- Reads -------------------------------------------------------------------------------------

  /** The first LIVE public photo of each person (the deck's first photo: newest first). */
  private async firstPhotoIds(ownerIds: string[], db: Db): Promise<Map<string, string>> {
    const first = new Map<string, string>();
    if (ownerIds.length === 0) return first;
    // One row per person, in the order of the card (newest first, then id): never every photo.
    const photos = await db.$queryRaw<{ id: string; ownerId: string }[]>`
      SELECT DISTINCT ON (owner_id) id, owner_id AS "ownerId"
      FROM swipe_photos
      WHERE owner_id = ANY(${ownerIds}::uuid[])
        AND status = 'LIVE' AND in_album = false AND deleted_at IS NULL
      ORDER BY owner_id, created_at DESC, id ASC`;
    for (const photo of photos) first.set(photo.ownerId, photo.id);
    return first;
  }

  /**
   * What `GET /swipe/flashes` reads, in ONE repeatable-read snapshot (as the list of viewers is), so
   * `people` and `mine` are read at the same instant and never disagree.
   */
  screen(viewer: CircleViewer, now: Date, people: number) {
    return this.prisma.$transaction(
      async (tx) => ({
        tray: await this.tray(viewer, now, people, tx),
        own: await this.ownTray(viewer.id, now, tx),
      }),
      { isolationLevel: 'RepeatableRead', maxWait: 10_000, timeout: 15_000 },
    );
  }

  /**
   * The tray (`people` of `GET /swipe/flashes`): at most `people` authors, each with all their
   * viewable live Flashes, from the very predicate of `circles`, so a listed Flash is an openable
   * one. Always the same number of queries: the Flashes of every chosen author come in one.
   * The order is decided in the database, in four steps: matches with an unseen Flash, the others
   * with one, then the same two with everything seen; inside each, the newest Flash first. An author
   * is grouped here and nothing that names them leaves: no id, no file key, no time of a view.
   */
  async tray(
    viewer: CircleViewer,
    now: Date,
    people: number,
    db: Db = this.prisma,
    extra?: Prisma.SwipeFlashWhereInput,
  ): Promise<TrayPersonRow[]> {
    const viewable: Prisma.SwipeFlashWhereInput = extra
      ? { AND: [viewableFlashWhere(viewer, now, 'EXCLUDE'), extra] }
      : viewableFlashWhere(viewer, now, 'EXCLUDE');
    const unseen: Prisma.SwipeFlashWhereInput = {
      views: { none: { viewerId: viewer.id, servedAt: { not: null } } },
    };
    const hasUnseen: Prisma.SwipeFlashWhereInput = { AND: [viewable, unseen] };
    const buckets = [
      { fromMatch: true, unseen: true },
      { fromMatch: false, unseen: true },
      { fromMatch: true, unseen: false },
      { fromMatch: false, unseen: false },
    ] as const;
    const chosen: { ownerId: string; fromMatch: boolean }[] = [];
    for (const bucket of buckets) {
      const room = people - chosen.length;
      if (room <= 0) break;
      const branch = bucket.fromMatch
        ? matchedBranch(viewer, now, 'EXCLUDE')
        : restBranch(viewer, now, 'EXCLUDE');
      const grouped = await db.swipeFlash.groupBy({
        by: ['ownerId'],
        where: {
          AND: [
            branch,
            ...(extra ? [extra] : []),
            { owner: { swipeFlashes: bucket.unseen ? { some: hasUnseen } : { none: hasUnseen } } },
          ],
        },
        _max: { createdAt: true },
        orderBy: [{ _max: { createdAt: 'desc' } }, { ownerId: 'asc' }],
        take: room,
      });
      for (const row of grouped) chosen.push({ ownerId: row.ownerId, fromMatch: bucket.fromMatch });
    }
    if (chosen.length === 0) return [];
    const ownerIds = chosen.map((c) => c.ownerId);
    const rows = await db.swipeFlash.findMany({
      where: { AND: [viewable, { ownerId: { in: ownerIds } }] },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        ownerId: true,
        viewMode: true,
        createdAt: true,
        views: { where: { viewerId: viewer.id }, select: { servedAt: true } },
        owner: {
          select: {
            swipeProfile: { select: { nickname: true } },
            adultVerification: { select: { status: true } },
          },
        },
      },
    });
    const photos = await this.firstPhotoIds(ownerIds, db);
    const byOwner = new Map<string, typeof rows>();
    for (const row of rows) {
      const own = byOwner.get(row.ownerId);
      if (own) own.push(row);
      else byOwner.set(row.ownerId, [row]);
    }
    const out: TrayPersonRow[] = [];
    for (const { ownerId, fromMatch } of chosen) {
      const own = byOwner.get(ownerId);
      if (!own || own.length === 0) continue;
      out.push({
        nickname: own[0]!.owner.swipeProfile?.nickname ?? null,
        verified: own[0]!.owner.adultVerification?.status === 'APPROVED',
        fromMatch,
        photoId: photos.get(ownerId) ?? null,
        // All of them, oldest first.
        flashes: own.map((row) => ({
          id: row.id,
          viewMode: row.viewMode,
          seen: row.views.some((view) => view.servedAt !== null),
          createdAt: row.createdAt,
        })),
      });
    }
    // The block of a person follows their Flashes: unseen first, matches first, then the newest.
    const key = (person: TrayPersonRow) => [
      person.flashes.some((flash) => !flash.seen) ? 0 : 1,
      person.fromMatch ? 0 : 1,
      -Math.max(...person.flashes.map((flash) => flash.createdAt.getTime())),
    ];
    return out.toSorted((a, b) => {
      const [ka, kb] = [key(a), key(b)];
      return ka[0]! - kb[0]! || ka[1]! - kb[1]! || ka[2]! - kb[2]!;
    });
  }

  /** The people of the tray whose Flashes are at one place: the same predicate, one more condition. */
  trayAt(viewer: CircleViewer, now: Date, placeKey: string, people: number) {
    return this.tray(viewer, now, people, this.prisma, { placeKey });
  }

  /** The caller's own tray circle: their first public photo and how many Flashes are live in time. */
  async ownTray(
    userId: string,
    now: Date,
    db: Db = this.prisma,
  ): Promise<{ photoId: string | null; live: number }> {
    const photos = await this.firstPhotoIds([userId], db);
    const live = await db.swipeFlash.count({ where: ownLiveFlashWhere(userId, now) });
    return { photoId: photos.get(userId) ?? null, live };
  }

  /** Whether the viewer may use Flash at all: an active account with no shared suspension in force. */
  async viewerAllowed(userId: string, now: Date): Promise<boolean> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { isActive: true },
    });
    if (!user?.isActive) return false;
    return (
      (await this.prisma.adultSuspension.count({ where: { userId, ...activeWhere(now) } })) === 0
    );
  }

  /**
   * The author's own Flashes, newest first (rows live 30 days after the end), each with how many
   * people are in its list: the very filter the list reads, counted in the same query. Every LIVE
   * one and every hidden one is there, whatever their number, and then the newest `take` others.
   * The mentioned people of all the live ones are looked up once.
   */
  async mine(ownerId: string, take: number, now: Date) {
    const select = {
      id: true,
      ref: true,
      status: true,
      viewMode: true,
      audience: true,
      expiresAt: true,
      endedAt: true,
      hiddenCause: true,
      altText: true,
      stickers: true,
      createdAt: true,
      ...PLACE_SELECT,
      _count: {
        select: { views: { where: { flash: { ownerId }, ...listedViewerWhere(ownerId, now) } } },
      },
    } satisfies Prisma.SwipeFlashSelect;
    const orderBy = [{ createdAt: 'desc' as const }, { id: 'asc' as const }];
    const isLive = { status: 'LIVE' as const, expiresAt: { gt: now } };
    const always = { OR: [isLive, { status: 'HIDDEN' as const }] };
    const [kept, others] = await Promise.all([
      this.prisma.swipeFlash.findMany({ where: { ownerId, ...always }, orderBy, select }),
      this.prisma.swipeFlash.findMany({ where: { ownerId, NOT: always }, orderBy, take, select }),
    ]);
    const live = kept.filter((row) => row.status === 'LIVE');
    // A Flash that ended between the two reads is in both: once is enough.
    const keptIds = new Set(kept.map((row) => row.id));
    const rows = [...kept, ...others.filter((row) => !keptIds.has(row.id))].toSorted(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || a.id.localeCompare(b.id),
    );
    // The stickers are the author's look at a Flash that is live: an ended or held one shows none.
    const standing = await mentionStanding(
      this.prisma,
      ownerId,
      [...new Set(live.flatMap((row) => mentionedIds(row.stickers)))],
      now,
    );
    const liveIds = new Set(live.map((row) => row.id));
    const out: ((typeof rows)[number] & { stickerViews: StickerView[] })[] = [];
    for (const row of rows) {
      out.push({
        ...row,
        stickerViews: liveIds.has(row.id)
          ? await stickersView(
              this.prisma,
              { id: row.id, ownerId, stickers: row.stickers },
              ownerId,
              now,
              standing,
            )
          : [],
      });
    }
    return out;
  }

  /**
   * Whether the author is in good standing for their list: an active account
   * with no shared suspension in force, with a Swipe profile that has a username and is not
   * suspended. The terms and the verification are not asked: the list is theirs on old terms too.
   */
  async authorInStanding(userId: string, now: Date, db: Db = this.prisma): Promise<boolean> {
    const user = await db.user.findUnique({
      where: { id: userId },
      select: {
        isActive: true,
        adultSuspensions: { where: activeWhere(now), take: 1, select: { id: true } },
        swipeProfile: { select: { nickname: true, suspendedAt: true, suspendedUntil: true } },
      },
    });
    if (!user?.isActive || user.adultSuspensions.length > 0) return false;
    return !!user.swipeProfile?.nickname && !isSuspended(user.swipeProfile, now);
  }

  /**
   * The author's list of one Flash, a page of it: null for everything but their own Flash that is
   * `LIVE`, in time and whose author is in standing. The people are the ones of `listedViewerWhere`,
   * by the name they opened it with (never their current one), newest first by the time of their
   * first serve (which is never sent out) and then by id; their reactions and photos come in one
   * more query each for the whole page, so the number of queries never depends on the number of people.
   */
  async viewersOf(
    ownerId: string,
    flashId: string,
    now: Date,
    skip: number,
    take: number,
  ): Promise<{
    total: number;
    items: {
      ref: string;
      nickname: string;
      photoId: string | null;
      reaction: ReactionKind | null;
    }[];
  } | null> {
    // One snapshot for the whole page: the Flash, the author's standing, the number, the page and the
    // reactions are read together, so the number is the length of the list that is shown.
    return this.prisma.$transaction(
      async (tx) => {
        const flash = await tx.swipeFlash.findFirst({
          where: { id: flashId, ownerId, status: 'LIVE', expiresAt: { gt: now } },
          select: { id: true },
        });
        if (!flash || !(await this.authorInStanding(ownerId, now, tx))) return null;
        const where = { flashId: flash.id, ...listedViewerWhere(ownerId, now) };
        const total = await tx.swipeFlashView.count({ where });
        const page = await tx.swipeFlashView.findMany({
          where,
          // Newest first by the first serve (`servedAt` is set once and never moved; every listed row
          // has one), then by id: the order is total, so a page never repeats or skips a person
          // while nobody new arrives. The time itself is never sent.
          orderBy: [{ servedAt: 'desc' }, { viewerId: 'asc' }],
          skip,
          take,
          select: { viewerId: true, viewerName: true },
        });
        const reactions = await tx.swipeFlashReaction.findMany({
          where: { flashId: flash.id, userId: { in: page.map((row) => row.viewerId) } },
          select: { userId: true, kind: true },
        });
        const kinds = new Map(reactions.map((row) => [row.userId, row.kind]));
        const photos = await this.firstPhotoIds(
          page.map((row) => row.viewerId),
          tx,
        );
        return {
          total,
          items: page.map((row) => ({
            ref: viewerRef(flash.id, row.viewerId),
            nickname: row.viewerName ?? '',
            photoId: photos.get(row.viewerId) ?? null,
            reaction: kinds.get(row.viewerId) ?? null,
          })),
        };
      },
      { isolationLevel: 'RepeatableRead', maxWait: 10_000, timeout: 15_000 },
    );
  }

  // ---- Candidates for the jobs -------------------------------------------------------------------

  private ids(rows: { id: string }[]): string[] {
    return rows.map((row) => row.id);
  }

  /**
   * `LIVE` or `HIDDEN` Flashes whose time has passed, the oldest first. A `HIDDEN` one that had
   * already ended when it was hidden (an archived Flash hidden by a report: `endedAt` set)
   * stays as it is until the team decides.
   */
  async dueEnds(now: Date, take: number, exclude: string[]): Promise<string[]> {
    return this.ids(
      await this.prisma.swipeFlash.findMany({
        where: {
          OR: [{ status: 'LIVE' }, { status: 'HIDDEN', endedAt: null }],
          expiresAt: { lte: now },
          id: { notIn: exclude },
        },
        orderBy: { expiresAt: 'asc' },
        take,
        select: { id: true },
      }),
    );
  }

  /** `EXPIRED` or `REMOVED` rows whose file is still there and may go (checked again under the lock). */
  async filesDue(now: Date, take: number, exclude: string[]): Promise<string[]> {
    return this.ids(
      await this.prisma.swipeFlash.findMany({
        where: {
          storageKey: { not: null },
          preserve: false,
          OR: [{ fileKeepUntil: null }, { fileKeepUntil: { lte: now } }],
          id: { notIn: exclude },
          // EXPIRED stays in whatever its cases: the plan holds it. REMOVED with a case can do nothing.
          // An EXPIRED one its author keeps (archive or Destacado) is not due.
          AND: [
            {
              OR: [
                { status: 'EXPIRED', archivedAt: null, highlightItems: { none: {} } },
                { status: 'REMOVED', ...noOpenCase },
              ],
            },
          ],
        },
        orderBy: { createdAt: 'asc' },
        take,
        select: { id: true },
      }),
    );
  }

  /** `LIVE` Flashes whose owner has lost standing (an inactive account, no nickname, ...). */
  async lostStanding(now: Date, take: number, exclude: string[]): Promise<string[]> {
    return this.ids(
      await this.prisma.swipeFlash.findMany({
        where: {
          status: 'LIVE',
          expiresAt: { gt: now },
          id: { notIn: exclude },
          owner: {
            // A suspension in force, Swipe's or shared, is not a standing end: it holds or hides on
            // its own path.
            adultSuspensions: { none: activeWhere(now) },
            AND: [
              { OR: [{ swipeProfile: { is: null } }, { swipeProfile: { is: notSuspended(now) } }] },
              {
                OR: [
                  { isActive: false },
                  { swipeProfile: { is: null } },
                  { swipeProfile: { is: { nickname: null } } },
                ],
              },
            ],
          },
        },
        orderBy: { createdAt: 'asc' },
        take,
        select: { id: true },
      }),
    );
  }

  /** `HELD` Flashes at the end of their term. */
  async heldDue(now: Date, take: number, exclude: string[]): Promise<string[]> {
    return this.ids(
      await this.prisma.swipeFlash.findMany({
        where: {
          status: 'HELD',
          preserve: false,
          fileKeepUntil: { lte: now },
          id: { notIn: exclude },
          ...noOpenCase,
        },
        orderBy: { fileKeepUntil: 'asc' },
        take,
        select: { id: true },
      }),
    );
  }

  /** `HELD` Flashes with no term and no open case. */
  async heldWithoutTerm(take: number, exclude: string[]): Promise<string[]> {
    return this.ids(
      await this.prisma.swipeFlash.findMany({
        where: {
          status: 'HELD',
          preserve: false,
          fileKeepUntil: null,
          id: { notIn: exclude },
          ...noOpenCase,
        },
        orderBy: { createdAt: 'asc' },
        take,
        select: { id: true },
      }),
    );
  }

  /** Rows that ended more than 30 days ago with no file left. */
  async rowsDue(now: Date, take: number, exclude: string[]): Promise<string[]> {
    const cutoff = new Date(now.getTime() - FLASH_ROW_KEEP_MS);
    return this.ids(
      await this.prisma.swipeFlash.findMany({
        where: {
          status: { in: ['EXPIRED', 'REMOVED'] },
          storageKey: null,
          preserve: false,
          OR: [{ endedAt: { lte: cutoff } }, { endedAt: null, expiresAt: { lte: cutoff } }],
          id: { notIn: exclude },
          ...noOpenCase,
        },
        orderBy: { expiresAt: 'asc' },
        take,
        select: { id: true },
      }),
    );
  }

  /**
   * Deletes up to `take` views of Flashes that ended: `EXPIRED`, past their time, or ended by their
   * author or by a lost standing (last row; a reported one goes too). One statement that locks
   * only the view rows and skips the ones somebody holds (a serve in flight keeps its row; the next
   * run takes it), and waits for nobody. Returns how many it deleted.
   */
  async deleteEndedViews(now: Date, take: number): Promise<number> {
    return this.prisma.$executeRaw`
      WITH due AS (
        SELECT v.flash_id, v.viewer_id
        FROM swipe_flash_views v
        JOIN swipe_flashes f ON f.id = v.flash_id
        WHERE f.status = 'EXPIRED'
           OR f.expires_at <= ${now}::timestamptz
           OR f.end_reason IN ('AUTHOR', 'STANDING')
        ORDER BY v.flash_id, v.viewer_id
        LIMIT ${take}
        FOR UPDATE OF v SKIP LOCKED
      )
      DELETE FROM swipe_flash_views v
      USING due
      WHERE v.flash_id = due.flash_id AND v.viewer_id = due.viewer_id`;
  }

  /**
   * Deletes up to `take` reactions of Flashes that ended, by the same test as their views and in
   * the same way: one statement that locks only the reaction rows, skips the ones somebody holds
   * and waits for nobody.
   */
  async deleteEndedReactions(now: Date, take: number): Promise<number> {
    return this.prisma.$executeRaw`
      WITH due AS (
        SELECT r.flash_id, r.user_id
        FROM swipe_flash_reactions r
        JOIN swipe_flashes f ON f.id = r.flash_id
        WHERE f.status = 'EXPIRED'
           OR f.expires_at <= ${now}::timestamptz
           OR f.end_reason IN ('AUTHOR', 'STANDING')
        ORDER BY r.flash_id, r.user_id
        LIMIT ${take}
        FOR UPDATE OF r SKIP LOCKED
      )
      DELETE FROM swipe_flash_reactions r
      USING due
      WHERE r.flash_id = due.flash_id AND r.user_id = due.user_id`;
  }

  /**
   * The answers of the Flashes whose time is up, whatever their status (a held, hidden or removed
   * Flash loses them with the rest), tombstones included: the predicate of the reactions, in
   * batches, skipping the rows somebody holds.
   */
  async deleteEndedAnswers(now: Date, take: number): Promise<number> {
    return this.prisma.$executeRaw`
      WITH due AS (
        SELECT a.flash_id, a.viewer_id, a.sticker_id
        FROM swipe_flash_answers a
        JOIN swipe_flashes f ON f.id = a.flash_id
        WHERE f.status = 'EXPIRED'
           OR f.expires_at <= ${now}::timestamptz
           OR f.end_reason IN ('AUTHOR', 'STANDING')
        ORDER BY a.flash_id, a.viewer_id, a.sticker_id
        LIMIT ${take}
        FOR UPDATE OF a SKIP LOCKED
      )
      DELETE FROM swipe_flash_answers a
      USING due
      WHERE a.flash_id = due.flash_id AND a.viewer_id = due.viewer_id
        AND a.sticker_id = due.sticker_id`;
  }

  /** Which of these keys (a file or a video's cover) a Flash row or a detached held case still points to (single MVCC snapshot). */
  async referencedKeys(keys: string[]): Promise<Set<string>> {
    if (keys.length === 0) return new Set();
    const rows = await this.prisma.$queryRaw<{ storageKey: string }[]>`
      SELECT storage_key AS "storageKey" FROM swipe_flashes WHERE storage_key = ANY(${keys}::text[])
      UNION
      SELECT poster_key AS "storageKey" FROM swipe_flashes WHERE poster_key = ANY(${keys}::text[])
      UNION
      SELECT storage_key AS "storageKey" FROM swipe_held_cases WHERE storage_key = ANY(${keys}::text[])
      UNION
      SELECT poster_key AS "storageKey" FROM swipe_held_cases WHERE poster_key = ANY(${keys}::text[])
      UNION
      SELECT cover_key AS "storageKey" FROM swipe_highlights WHERE cover_key = ANY(${keys}::text[])`;
    return new Set(rows.map((row) => row.storageKey));
  }

  // ---- The transition under the lock -------------------------------------------------------------

  /**
   * Takes the locks in the order every change of a Flash uses: the owner's account row
   * (the lock an account's deletion needs), the owner's profile (the lock a suspension needs), then
   * the Flash. Returns the owner, or null when the Flash is gone, is not the author's, or (with
   * `skipLocked`, the jobs) another worker holds it. The account and the profile are waited for:
   * they are held only for an instant, and nobody holds the Flash while waiting for them.
   */
  private async lock(
    tx: Prisma.TransactionClient,
    id: string,
    authorId: string | undefined,
    skipLocked: boolean,
  ): Promise<string | null> {
    const row = await tx.swipeFlash.findUnique({ where: { id }, select: { ownerId: true } });
    if (!row || (authorId !== undefined && row.ownerId !== authorId)) return null;
    const account = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id FROM users WHERE id = ${row.ownerId}::uuid FOR KEY SHARE`;
    if (account.length === 0) return null;
    await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${row.ownerId}::uuid FOR SHARE`;
    const flash = skipLocked
      ? await tx.$queryRaw<{ id: string }[]>`SELECT id FROM swipe_flashes
          WHERE id = ${id}::uuid FOR UPDATE SKIP LOCKED`
      : await tx.$queryRaw<{ id: string }[]>`SELECT id FROM swipe_flashes
          WHERE id = ${id}::uuid FOR UPDATE`;
    return flash.length === 0 ? null : row.ownerId;
  }

  /** A report or a takedown about the Flash that nobody has decided. */
  private async openCase(db: Db, flashId: string): Promise<boolean> {
    if ((await db.swipeReport.count({ where: { flashId, status: 'OPEN' }, take: 1 })) > 0) {
      return true;
    }
    return (await db.swipeTakedown.count({ where: { flashId, status: 'OPEN' }, take: 1 })) > 0;
  }

  /**
   * Lost standing, judged only when no suspension is in force, Swipe's or
   * shared: a suspension hides or holds on its own path, and ending the Flash here would
   * delete what it must keep. The verification is a badge and a lost one ends nothing.
   */
  private async standingLost(db: Db, ownerId: string, now: Date): Promise<boolean> {
    const profile = await db.swipeProfile.findUnique({ where: { userId: ownerId } });
    if (isSuspended(profile, now)) return false;
    if ((await db.adultSuspension.count({ where: { userId: ownerId, ...activeWhere(now) } })) > 0) {
      return false;
    }
    const user = await db.user.findUnique({ where: { id: ownerId }, select: { isActive: true } });
    if (!user?.isActive) return true;
    // A new version of the terms ends no Flash, nor does a lost verification.
    return !profile || !profile.nickname;
  }

  private write(tx: Prisma.TransactionClient, id: string, change: FlashChange) {
    return tx.swipeFlash.update({
      where: { id },
      data: {
        status: change.status,
        endedAt: change.endedAt,
        endReason: change.endReason,
        fileKeepUntil: change.fileKeepUntil,
      },
    });
  }

  /**
   * One step on one Flash, in one transaction that starts with the locks and reads everything
   * again before deciding. If the file may go once the step is done, its key is set to null **in
   * the same transaction**; the caller removes the file only after this has committed, so a crash
   * between the two leaves a file with no row (the orphan sweep deletes it) and never a row
   * pointing at a file that is gone. `at` is the clock of a test; without it the time is read
   * after the locks are held.
   */
  async settle(
    id: string,
    step: FlashStep,
    options: { at?: Date; skipLocked?: boolean } = {},
  ): Promise<Settled> {
    const settled = await this.prisma.$transaction((tx) => this.settleIn(tx, id, step, options), {
      timeout: 15_000,
    });
    // After the commit, so a rolled-back archive never counts: the figure stays exact within the minute.
    if (settled.archivedBytes > 0) this.archive.add(settled.archivedBytes);
    return settled;
  }

  /** `settle` inside a transaction the caller owns (the bulk deletion runs many in one). */
  private async settleIn(
    tx: Prisma.TransactionClient,
    id: string,
    step: FlashStep,
    options: { at?: Date; skipLocked?: boolean } = {},
  ): Promise<Settled> {
    {
      {
        const authorId =
          step.kind === 'END' || step.kind === 'UNARCHIVE' ? step.authorId : undefined;
        const ownerId = await this.lock(tx, id, authorId, options.skipLocked ?? false);
        if (!ownerId) return NOTHING;
        const now = options.at ?? new Date();
        let flash = await tx.swipeFlash.findUniqueOrThrow({ where: { id } });
        const openCase = await this.openCase(tx, id);
        let changed = false;
        const coverKeys: string[] = [];
        let archivedBytes = 0;

        if (step.kind === 'ROW') {
          if (!rowMayGo(asFacts(flash), openCase, now)) return { ...NOTHING, found: true };
          await tx.swipeFlash.delete({ where: { id } });
          return {
            found: true,
            changed: true,
            status: null,
            removeKey: null,
            coverKeys,
            archivedBytes: 0,
          };
        }

        // What the author no longer sees answers as if it did not exist: a 204 here would tell apart the
        // row kept for a case from the one already gone.
        if (step.kind === 'END' && authorId && !authorSees(asFacts(flash), now)) return NOTHING;

        let change: FlashChange | null = null;
        if (step.kind === 'END') change = planEnd(asFacts(flash), step.trigger, openCase, now);
        if (step.kind === 'LOST_STANDING' && (await this.standingLost(tx, ownerId, now))) {
          change = planEnd(asFacts(flash), 'STANDING', openCase, now);
        }
        if (step.kind === 'RELEASE') change = planRelease(asFacts(flash), openCase, now);
        // Whatever the step, a file that a case needs is never left under a status that deletes it.
        change ??= planHold({ ...asFacts(flash), kept: await isKept(tx, flash) }, openCase);
        if (change) {
          const before = flash.status;
          flash = await this.write(tx, id, change);
          changed = true;
          // The archive: a Flash that ends by its time is saved in this very transaction,
          // under the Flash's lock, so the file is never between "ended" and "kept" for the job to
          // delete. The author's switch and terms are read now, from the locked profile.
          if (
            endsIntoArchive(step, before, change.status, change.endReason, flash.viewMode) &&
            (await this.archive.verdict(tx, flash)) === 'ARCHIVE'
          ) {
            flash = await tx.swipeFlash.update({ where: { id }, data: { archivedAt: now } });
            archivedBytes = flash.fileBytes ?? 0;
          }
        } else if (
          step.kind === 'TERM' &&
          flash.status === 'HELD' &&
          !flash.preserve &&
          flash.fileKeepUntil === null &&
          !openCase
        ) {
          flash = await tx.swipeFlash.update({
            where: { id },
            data: { fileKeepUntil: new Date(now.getTime() + FLASH_HELD_TERM_MS) },
          });
          changed = true;
        }

        // Ended by the author, by a lost standing, or taken out of the archive: it leaves the archive
        // and every Destacado, and a cover made from it goes (the file then follows its own rules).
        const lets =
          step.kind === 'UNARCHIVE' ||
          (step.kind === 'END' && step.trigger !== 'TIME') ||
          (step.kind === 'LOST_STANDING' && change !== null);
        if (lets && (await isKept(tx, flash))) {
          coverKeys.push(...(await letGo(tx, id)));
          flash = { ...flash, archivedAt: null };
          changed = true;
          // Nobody keeps it now: a case that was waiting beside the archive holds the file.
          const hold = planHold(asFacts(flash), openCase);
          if (hold) flash = await this.write(tx, id, hold);
        }

        let removeKey: string | null = null;
        const kept = await isKept(tx, flash);
        if (fileMayGo({ ...asFacts(flash), kept }, openCase, now)) {
          removeKey = flash.storageKey;
          flash = await tx.swipeFlash.update({ where: { id }, data: { storageKey: null } });
          changed = true;
        }
        return { found: true, changed, status: flash.status, removeKey, coverKeys, archivedBytes };
      }
    }
  }

  /**
   * Takes the author's own Flashes out of their archive and every Destacado, all in one
   * transaction. Each goes through the very settle of a single delete, in id order, so two bulk calls never
   * wait on each other. Ids that are not the author's, or not in the archive, are
   * skipped without a word. A Destacado emptied by it goes, with its cover. Returns how many
   * Flashes were taken out and what is left to remove from disk after the commit.
   */
  async unarchiveMany(
    authorId: string,
    ids: string[],
    at?: Date,
  ): Promise<{ count: number; keys: string[] }> {
    const sorted = [...new Set(ids)].toSorted();
    return this.prisma.$transaction(
      async (tx) => {
        const own = await tx.swipeFlash.findMany({
          where: { id: { in: sorted }, ownerId: authorId, archivedAt: { not: null } },
          select: { id: true },
          orderBy: { id: 'asc' },
        });
        const touched = (
          await tx.swipeHighlightItem.findMany({
            where: { flashId: { in: own.map((row) => row.id) } },
            select: { highlightId: true },
          })
        ).map((row) => row.highlightId);
        const keys: string[] = [];
        let count = 0;
        for (const { id } of own) {
          const settled = await this.settleIn(tx, id, { kind: 'UNARCHIVE', authorId }, { at });
          if (!settled.found) continue;
          count += 1;
          if (settled.removeKey) keys.push(settled.removeKey);
          keys.push(...settled.coverKeys);
        }
        const emptied = await tx.swipeHighlight.findMany({
          where: { id: { in: [...new Set(touched)] }, items: { none: {} } },
          select: { id: true, coverKey: true },
        });
        if (emptied.length > 0) {
          await tx.swipeHighlight.deleteMany({
            where: { id: { in: emptied.map((row) => row.id) } },
          });
          for (const row of emptied) if (row.coverKey) keys.push(row.coverKey);
        }
        return { count, keys };
      },
      { timeout: 30_000 },
    );
  }

  /** The ids of the author's archive, a slice of them (the whole archive goes slice by slice). */
  async archivedIds(authorId: string, take: number): Promise<string[]> {
    const rows = await this.prisma.swipeFlash.findMany({
      where: { ownerId: authorId, archivedAt: { not: null } },
      select: { id: true },
      orderBy: { id: 'asc' },
      take,
    });
    return rows.map((row) => row.id);
  }
}
