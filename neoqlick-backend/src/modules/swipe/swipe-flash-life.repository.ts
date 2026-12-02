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
import {
  listedViewerWhere,
  matchedBranch,
  restBranch,
  type CircleViewer,
} from './swipe-flash.viewable.js';
import { viewerRef, type ReactionKind } from './swipe-flash-view.rules.js';

type Db = PrismaService | Prisma.TransactionClient;

/** What can happen to a Flash under its lock (6.2.1.2). Every one leaves the file to `fileMayGo`. */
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
  | { kind: 'ROW' };

export interface Settled {
  /** False when the Flash is gone, belongs to someone else, or another worker holds its lock. */
  found: boolean;
  /** The status changed, the term was set, the key was cleared or the row was deleted. */
  changed: boolean;
  status: FlashFacts['status'] | null;
  /** The key whose row has just been cleared and whose file must now be removed. */
  removeKey: string | null;
}

const NOTHING: Settled = { found: false, changed: false, status: null, removeKey: null };

export interface CircleRow {
  id: string;
  viewMode: 'WINDOW' | 'ONCE';
  nickname: string | null;
  verified: boolean;
  /** The file was served to the viewer at least once (a `WINDOW` Flash; an `ONCE` one is then gone). */
  seen: boolean;
}

export type { CircleViewer };

type CircleSelected = {
  id: string;
  viewMode: 'WINDOW' | 'ONCE';
  views: { servedAt: Date | null }[];
  owner: {
    swipeProfile: { nickname: string | null } | null;
    adultVerification: { status: string } | null;
  };
};

const asFacts = (flash: SwipeFlash): FlashFacts => flash;

/** No report and no takedown about the Flash is open: what its plan needs to act on a file or a row. */
const noOpenCase = {
  reports: { none: { status: 'OPEN' } },
  takedowns: { none: { status: 'OPEN' } },
} as const satisfies Prisma.SwipeFlashWhereInput;

/**
 * The life of a Flash after it is published: the author's list, the circles, and every transition
 * and job of 6.2.1.5 and 6.2.1.6. The lock order is the one of the whole feature: the owner's
 * account row, the owner's Swipe profile, then the Flash.
 */
@Injectable()
export class SwipeFlashLifeRepository {
  constructor(private readonly prisma: PrismaService) {}

  // ---- Reads -------------------------------------------------------------------------------------

  private shape(rows: CircleSelected[]): CircleRow[] {
    return rows.map((row) => ({
      id: row.id,
      viewMode: row.viewMode,
      nickname: row.owner.swipeProfile?.nickname ?? null,
      verified: row.owner.adultVerification?.status === 'APPROVED',
      seen: row.views.some((view) => view.servedAt !== null),
    }));
  }

  /**
   * The Flashes the viewer may open now, at most `take`, never the file: `LIVE` and not past its
   * time, whatever a job has done. The owner's matches come first. `DECK` needs the viewer's
   * filters to fit the owner (photos or none), `MATCHES` needs a match; both need a block-free pair, an
   * owner in good standing and not the viewer themselves.
   */
  async circles(
    viewer: CircleViewer,
    now: Date,
    take: number,
  ): Promise<{ fromMatch: boolean; row: CircleRow }[]> {
    const select = {
      id: true,
      viewMode: true,
      views: { where: { viewerId: viewer.id }, select: { servedAt: true } },
      owner: {
        select: {
          swipeProfile: { select: { nickname: true } },
          adultVerification: { select: { status: true } },
        },
      },
    } as const;
    const order = [{ createdAt: 'desc' }, { id: 'asc' }] as const;
    // The two branches of the predicate the opening reads (swipe-flash.viewable.ts): what is
    // listed here is what can be opened, an ONCE one already seen being neither.
    const matched = await this.prisma.swipeFlash.findMany({
      where: matchedBranch(viewer, now, 'EXCLUDE'),
      orderBy: [...order],
      take,
      select,
    });
    const rest =
      matched.length >= take
        ? []
        : await this.prisma.swipeFlash.findMany({
            where: restBranch(viewer, now, 'EXCLUDE'),
            orderBy: [...order],
            take: take - matched.length,
            select,
          });
    return [
      ...this.shape(matched).map((row) => ({ fromMatch: true, row })),
      ...this.shape(rest).map((row) => ({ fromMatch: false, row })),
    ];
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
   * people are in its list: the very filter the list reads, counted in the same query.
   */
  mine(ownerId: string, take: number, now: Date) {
    return this.prisma.swipeFlash.findMany({
      where: { ownerId },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take,
      select: {
        id: true,
        ref: true,
        status: true,
        viewMode: true,
        audience: true,
        expiresAt: true,
        endedAt: true,
        hiddenCause: true,
        _count: {
          select: { views: { where: { flash: { ownerId }, ...listedViewerWhere(ownerId, now) } } },
        },
      },
    });
  }

  /**
   * Whether the author is in good standing for their list (R4 of the design): an active account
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
   * by the name they opened it with (never their current one), then by id; their reactions come in
   * one more query for the whole page, so the number of queries never depends on the number of people.
   */
  async viewersOf(
    ownerId: string,
    flashId: string,
    now: Date,
    skip: number,
    take: number,
  ): Promise<{
    total: number;
    items: { ref: string; nickname: string; reaction: ReactionKind | null }[];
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
          orderBy: [{ viewerName: 'asc' }, { viewerId: 'asc' }],
          skip,
          take,
          select: { viewerId: true, viewerName: true },
        });
        const reactions = await tx.swipeFlashReaction.findMany({
          where: { flashId: flash.id, userId: { in: page.map((row) => row.viewerId) } },
          select: { userId: true, kind: true },
        });
        const kinds = new Map(reactions.map((row) => [row.userId, row.kind]));
        return {
          total,
          items: page.map((row) => ({
            ref: viewerRef(flash.id, row.viewerId),
            nickname: row.viewerName ?? '',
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

  /** `LIVE` or `HIDDEN` Flashes whose time has passed, the oldest first. */
  async dueEnds(now: Date, take: number, exclude: string[]): Promise<string[]> {
    return this.ids(
      await this.prisma.swipeFlash.findMany({
        where: {
          status: { in: ['LIVE', 'HIDDEN'] },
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
          AND: [{ OR: [{ status: 'EXPIRED' }, { status: 'REMOVED', ...noOpenCase }] }],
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
   * author or by a lost standing (3.2, last row; a reported one goes too). One statement that locks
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

  /** Which of these keys a Flash row or an O1 held case still points to. */
  async referencedKeys(keys: string[]): Promise<Set<string>> {
    const [flashes, held] = await Promise.all([
      this.prisma.swipeFlash.findMany({
        where: { storageKey: { in: keys } },
        select: { storageKey: true },
      }),
      this.prisma.swipeHeldCase.findMany({
        where: { storageKey: { in: keys } },
        select: { storageKey: true },
      }),
    ]);
    return new Set([
      ...flashes.flatMap((row) => (row.storageKey ? [row.storageKey] : [])),
      ...held.flatMap((row) => (row.storageKey ? [row.storageKey] : [])),
    ]);
  }

  // ---- The transition under the lock -------------------------------------------------------------

  /**
   * Takes the locks in the order every change of a Flash uses (6.2.1.5): the owner's account row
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
   * Lost standing (R4 of the design), judged only when no suspension is in force, Swipe's or
   * shared: a suspension hides or holds on its own path (6.2.1.8), and ending the Flash here would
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
    // A new version of the terms ends no Flash (decision 37), nor does a lost verification.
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
    return this.prisma.$transaction(
      async (tx) => {
        const authorId = step.kind === 'END' ? step.authorId : undefined;
        const ownerId = await this.lock(tx, id, authorId, options.skipLocked ?? false);
        if (!ownerId) return NOTHING;
        const now = options.at ?? new Date();
        let flash = await tx.swipeFlash.findUniqueOrThrow({ where: { id } });
        const openCase = await this.openCase(tx, id);
        let changed = false;

        if (step.kind === 'ROW') {
          if (!rowMayGo(asFacts(flash), openCase, now)) return { ...NOTHING, found: true };
          await tx.swipeFlash.delete({ where: { id } });
          return { found: true, changed: true, status: null, removeKey: null };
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
        change ??= planHold(asFacts(flash), openCase);
        if (change) {
          flash = await this.write(tx, id, change);
          changed = true;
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

        let removeKey: string | null = null;
        if (fileMayGo(asFacts(flash), openCase, now)) {
          removeKey = flash.storageKey;
          flash = await tx.swipeFlash.update({ where: { id }, data: { storageKey: null } });
          changed = true;
        }
        return { found: true, changed, status: flash.status, removeKey };
      },
      { timeout: 15_000 },
    );
  }
}
