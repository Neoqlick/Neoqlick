import { Injectable } from '@nestjs/common';
import { PLACE_SELECT, placeView, type PlaceView } from './swipe-places.view.js';
import { stickersView, type StickerView } from './swipe-flash-stickers.view.js';
import type { Prisma, SwipeProfile } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { activeWhere } from '../adult/adult.repository.js';
import { lockAccounts, lockPair } from '../adult/pair-lock.js';
import { assertAllowedProfile } from './swipe-allowed.js';
import {
  circleViewerOf,
  matchedBranch,
  ownLiveFlashWhere,
  restBranch,
  viewableFlashWhere,
} from './swipe-flash.viewable.js';
import { newFlashToken, TOKEN_TTL_MS, type ReactionKind } from './swipe-flash-view.rules.js';
import type { FlashVerdict } from './swipe.repository.js';

type Db = PrismaService | Prisma.TransactionClient;

/** Every transaction here waits for a connection and for its locks longer than the defaults. */
export const TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 } as const;

/** What the closed viewer shows about a Flash the caller may open (`GET /swipe/flashes/:id`). */
export interface ClosedFlash {
  id: string;
  nickname: string | null;
  verified: boolean;
  once: boolean;
  seen: boolean;
  fromMatch: boolean;
  mine: boolean;
}

export interface OpenedFlash {
  token: string;
  /** The Flash's reference, for the report sheet and the removal form. */
  ref: string;
  width: number;
  height: number;
  once: boolean;
  /** The reaction the person gave this Flash, if any (never the author's own). */
  myReaction: ReactionKind | null;
  /** The location sticker, with its box and no coordinates. */
  place: PlaceView | null;
  /** The interactive stickers as this person sees them; a mention only to who it is for. */
  stickers: StickerView[];
  /** What the author says the picture shows. */
  altText: string | null;
}

function shapeClosed(
  row: {
    id: string;
    viewMode: 'WINDOW' | 'ONCE';
    views: { servedAt: Date | null }[];
    owner: {
      swipeProfile: { nickname: string | null } | null;
      adultVerification: { status: string } | null;
    };
  },
  fromMatch: boolean,
  mine: boolean,
): ClosedFlash {
  return {
    id: row.id,
    nickname: row.owner.swipeProfile?.nickname ?? null,
    verified: row.owner.adultVerification?.status === 'APPROVED',
    once: row.viewMode === 'ONCE',
    seen: row.views.some((view) => view.servedAt !== null),
    fromMatch,
    mine,
  };
}

/** The viewer as the locks find them: null when they may not use Flash any more. */
type Standing = { profile: SwipeProfile } | null;

/** Whether the person may use Flash now: active, no shared suspension, entered, not suspended. */
async function viewerStanding(db: Db, viewerId: string, now: Date): Promise<Standing> {
  const user = await db.user.findUnique({ where: { id: viewerId }, select: { isActive: true } });
  if (!user?.isActive) return null;
  if ((await db.adultSuspension.count({ where: { userId: viewerId, ...activeWhere(now) } })) > 0) {
    return null;
  }
  const profile = await db.swipeProfile.findUnique({ where: { userId: viewerId } });
  try {
    return { profile: assertAllowedProfile(profile, now) };
  } catch {
    return null;
  }
}

/**
 * Opening a Flash and getting its file: one transaction each, taking
 * the pair's lock, the accounts' rows, the Flash `FOR SHARE` and then the person's own row, in the
 * order, and reading every condition again under them with the clock of that moment.
 * Neither writes the Flash nor the profile.
 */
@Injectable()
export class SwipeFlashViewRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Whether the Flash is the person's own and live (the one case a person with no name may open). */
  async isOwnLive(userId: string, flashId: string, now: Date): Promise<boolean> {
    return (
      (await this.prisma.swipeFlash.count({
        where: { id: flashId, ...ownLiveFlashWhere(userId, now) },
        take: 1,
      })) > 0
    );
  }

  /**
   * The file of the person's own Flash while it is live and in time, read with no lock and writing
   * nothing: its key, or null for everything else (not theirs, ended, hidden, held, removed, no file).
   */
  async ownLiveKey(userId: string, flashId: string, now: Date): Promise<string | null> {
    const row = await this.prisma.swipeFlash.findFirst({
      where: { id: flashId, ...ownLiveFlashWhere(userId, now) },
      select: { storageKey: true },
    });
    return row?.storageKey ?? null;
  }

  /**
   * The closed viewer's facts (`GET /swipe/flashes/:id`): a Flash the person may open now, or the
   * person's own live one, read with no lock and writing nothing. Null for everything else.
   */
  async closed(userId: string, profile: SwipeProfile, id: string, now: Date) {
    const viewer = circleViewerOf(userId, profile, now);
    const select = {
      id: true,
      viewMode: true,
      views: { where: { viewerId: userId }, select: { servedAt: true } },
      owner: {
        select: {
          swipeProfile: { select: { nickname: true } },
          adultVerification: { select: { status: true } },
        },
      },
    } as const;
    const own = await this.prisma.swipeFlash.findFirst({
      where: { id, ...ownLiveFlashWhere(userId, now) },
      select,
    });
    if (own) return shapeClosed(own, false, true);
    const matched = await this.prisma.swipeFlash.findFirst({
      where: { id, ...matchedBranch(viewer, now, 'EXCLUDE') },
      select,
    });
    if (matched) return shapeClosed(matched, true, false);
    const rest = await this.prisma.swipeFlash.findFirst({
      where: { id, ...restBranch(viewer, now, 'EXCLUDE') },
      select,
    });
    return rest ? shapeClosed(rest, false, false) : null;
  }

  /**
   * Takes the locks every opening and serving takes, in the standard lock order: the pair (never for
   * the author's own), the accounts' rows, the Flash `FOR SHARE`. False when anything is gone.
   */
  async lockFlash(
    tx: Prisma.TransactionClient,
    viewerId: string,
    flashId: string,
  ): Promise<{ ownerId: string; own: boolean } | null> {
    const head = await tx.swipeFlash.findUnique({
      where: { id: flashId },
      select: { ownerId: true },
    });
    if (!head) return null;
    const own = head.ownerId === viewerId;
    if (!own) await lockPair(tx, viewerId, head.ownerId);
    if (!(await lockAccounts(tx, viewerId, head.ownerId))) return null;
    const flash = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id FROM swipe_flashes WHERE id = ${flashId}::uuid FOR SHARE`;
    return flash.length === 0 ? null : { ownerId: head.ownerId, own };
  }

  /**
   * Whether the Flash may be opened by this person under the locks: their own live one, or one the
   * predicate lets them see; and the person themselves still in good standing, with a name when
   * the Flash is somebody else's. Returns the profile it read, or null.
   */
  async allowed(
    tx: Prisma.TransactionClient,
    viewerId: string,
    flashId: string,
    own: boolean,
    now: Date,
  ): Promise<SwipeProfile | null> {
    const standing = await viewerStanding(tx, viewerId, now);
    if (!standing) return null;
    const { profile } = standing;
    if (own) {
      const found = await tx.swipeFlash.count({
        where: { id: flashId, ...ownLiveFlashWhere(viewerId, now) },
        take: 1,
      });
      return found > 0 ? profile : null;
    }
    if (!profile.nickname) return null;
    const viewer = circleViewerOf(viewerId, profile, now);
    const found = await tx.swipeFlash.count({
      // An ONCE one already served is not left out here: the statement of the opening decides it,
      // and a serve never meets one (the token of a served view is gone).
      where: { id: flashId, ...viewableFlashWhere(viewer, now, 'INCLUDE') },
      take: 1,
    });
    return found > 0 ? profile : null;
  }

  /**
   * `POST /swipe/flashes/:id/view`: the one place a view starts. One statement decides whether the
   * person gets a token: `ONCE` gives one only to a person with no row or whose token ran out with
   * the file never served; `WINDOW` and the author's own opening always give a new one and the old
   * token dies. Null when anything says no (the one answer of everything that is not told apart).
   */
  async open(viewerId: string, flashId: string, at?: Date): Promise<OpenedFlash | null> {
    return this.prisma.$transaction(async (tx) => {
      const locked = await this.lockFlash(tx, viewerId, flashId);
      if (!locked) return null;
      const now = at ?? new Date();
      if (!(await this.allowed(tx, viewerId, flashId, locked.own, now))) return null;
      const flash = await tx.swipeFlash.findUniqueOrThrow({
        where: { id: flashId },
        select: {
          ref: true,
          viewMode: true,
          width: true,
          height: true,
          ownerId: true,
          stickers: true,
          altText: true,
          ...PLACE_SELECT,
        },
      });
      const once = flash.viewMode === 'ONCE' && !locked.own;
      const token = await this.issue(tx, flashId, viewerId, once, now);
      if (token === null) return null;
      const reaction = await tx.swipeFlashReaction.findUnique({
        where: { flashId_userId: { flashId, userId: viewerId } },
        select: { kind: true },
      });
      return {
        token,
        ref: flash.ref,
        width: flash.width,
        height: flash.height,
        once: flash.viewMode === 'ONCE',
        myReaction: locked.own ? null : (reaction?.kind ?? null),
        place: placeView(flash),
        stickers: await stickersView(
          tx,
          { id: flashId, ownerId: flash.ownerId, stickers: flash.stickers },
          viewerId,
          now,
        ),
        altText: flash.altText,
      };
    }, TX_OPTIONS);
  }

  /**
   * `PUT /swipe/flashes/:id/reaction`: the person's one reaction, set or changed. Under the locks
   * of an opening (the pair, the accounts, the Flash `FOR SHARE`, then their own view row) and with
   * every condition read again there: the file was served to them and they are still in the list,
   * and the Flash is one they may still open; the author never reacts to their own. Nothing is
   * written otherwise, so a block or an end between the request and its transaction leaves no row.
   */
  async react(viewerId: string, flashId: string, kind: ReactionKind, at?: Date): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const locked = await this.lockFlash(tx, viewerId, flashId);
      if (!locked || locked.own) return false;
      await tx.$queryRaw`SELECT 1 FROM swipe_flash_views
        WHERE flash_id = ${flashId}::uuid AND viewer_id = ${viewerId}::uuid FOR UPDATE`;
      const now = at ?? new Date();
      const view = await tx.swipeFlashView.findUnique({
        where: { flashId_viewerId: { flashId, viewerId } },
        select: { servedAt: true, listed: true },
      });
      if (!view?.servedAt || !view.listed) return false;
      if (!(await this.allowed(tx, viewerId, flashId, false, now))) return false;
      await tx.swipeFlashReaction.upsert({
        where: { flashId_userId: { flashId, userId: viewerId } },
        create: { flashId, userId: viewerId, kind },
        update: { kind },
      });
      return true;
    }, TX_OPTIONS);
  }

  /**
   * The Flash half of a reply (`POST /swipe/matches/:id/messages` with `flashId`), run inside the
   * message's own transaction after the pair's lock: the accounts' rows, the Flash `FOR SHARE`, then
   * the person's own view row, the order of an opening, and every condition read again under them
   * with the clock of that moment: the partner's Flash, the file served to the person
   * (`servedAt`) and the Flash one they may still open (live, in time, its author in good standing,
   * the audience and their filters, no block, not reported by them; an `ONCE` one they saw counts).
   * Being in the author's list is not asked: a reply goes to the chat, not to the list. 'GONE' when
   * an account is gone (the match with it); 'UNAVAILABLE' for everything else; nothing is written.
   */
  async replyVerdict(
    tx: Prisma.TransactionClient,
    senderId: string,
    partnerId: string,
    flashId: string,
  ): Promise<FlashVerdict> {
    if (!(await lockAccounts(tx, senderId, partnerId))) return 'GONE';
    // Lock the Flash only when it belongs to the partner whose account row we hold.
    const locked = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id FROM swipe_flashes WHERE id = ${flashId}::uuid AND owner_id = ${partnerId}::uuid FOR SHARE`;
    if (locked.length === 0) return 'UNAVAILABLE';
    await tx.$queryRaw`SELECT 1 FROM swipe_flash_views
      WHERE flash_id = ${flashId}::uuid AND viewer_id = ${senderId}::uuid FOR UPDATE`;
    const view = await tx.swipeFlashView.findUnique({
      where: { flashId_viewerId: { flashId, viewerId: senderId } },
      select: { servedAt: true },
    });
    if (!view?.servedAt) return 'UNAVAILABLE';
    return (await this.allowed(tx, senderId, flashId, false, new Date())) ? 'OK' : 'UNAVAILABLE';
  }

  /** `DELETE /swipe/flashes/:id/reaction`: takes the person's own reaction away, whatever else is true. */
  async unreact(userId: string, flashId: string): Promise<void> {
    await this.prisma.swipeFlashReaction.deleteMany({ where: { flashId, userId } });
  }

  private async issue(
    tx: Prisma.TransactionClient,
    flashId: string,
    viewerId: string,
    once: boolean,
    now: Date,
  ): Promise<string | null> {
    const { token, hash } = newFlashToken();
    const expiresAt = new Date(now.getTime() + TOKEN_TTL_MS);
    const rows = once
      ? await tx.$queryRaw<{ flash_id: string }[]>`
          INSERT INTO swipe_flash_views AS v (flash_id, viewer_id, token_hash, token_expires_at)
          VALUES (${flashId}::uuid, ${viewerId}::uuid, ${hash}, ${expiresAt}::timestamptz)
          ON CONFLICT (flash_id, viewer_id) DO UPDATE
            SET token_hash = EXCLUDED.token_hash, token_expires_at = EXCLUDED.token_expires_at
            WHERE v.served_at IS NULL
              AND (v.token_hash IS NULL OR v.token_expires_at IS NULL
                   OR v.token_expires_at <= ${now}::timestamptz)
          RETURNING flash_id`
      : await tx.$queryRaw<{ flash_id: string }[]>`
          INSERT INTO swipe_flash_views AS v (flash_id, viewer_id, token_hash, token_expires_at)
          VALUES (${flashId}::uuid, ${viewerId}::uuid, ${hash}, ${expiresAt}::timestamptz)
          ON CONFLICT (flash_id, viewer_id) DO UPDATE
            SET token_hash = EXCLUDED.token_hash, token_expires_at = EXCLUDED.token_expires_at
          RETURNING flash_id`;
    return rows.length === 0 ? null : token;
  }

  /**
   * What a token points to, read with no lock: the person it was given to and the file of its
   * Flash. Null for a token nobody holds.
   */
  async tokenHead(hash: string): Promise<{ viewerId: string; storageKey: string | null } | null> {
    const row = await this.prisma.swipeFlashView.findUnique({
      where: { tokenHash: hash },
      select: { viewerId: true, flash: { select: { storageKey: true } } },
    });
    return row ? { viewerId: row.viewerId, storageKey: row.flash.storageKey } : null;
  }

  /**
   * `GET /swipe/flash-files/:token`, the part that decides: under the locks, every condition of
   * the opening again, the token still the one stored and not run out, and the file still the one
   * whose bytes were read. Then, in the same transaction, the file is spent: the row says it was
   * served, is listed (not for the author) with the name the person opens it with, and the token is
   * gone. True when the bytes may be sent, after this has committed; false writes nothing.
   */
  async serve(viewerId: string, hash: string, storageKey: string, at?: Date): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const head = await tx.swipeFlashView.findUnique({
        where: { tokenHash: hash },
        select: { flashId: true, viewerId: true },
      });
      if (!head || head.viewerId !== viewerId) return false;
      const locked = await this.lockFlash(tx, viewerId, head.flashId);
      if (!locked) return false;
      await tx.$queryRaw`SELECT 1 FROM swipe_flash_views
        WHERE flash_id = ${head.flashId}::uuid AND viewer_id = ${viewerId}::uuid FOR UPDATE`;
      const now = at ?? new Date();
      const view = await tx.swipeFlashView.findUnique({
        where: { flashId_viewerId: { flashId: head.flashId, viewerId } },
      });
      if (!view || view.tokenHash !== hash || !view.tokenExpiresAt || view.tokenExpiresAt <= now) {
        return false;
      }
      const flash = await tx.swipeFlash.findUnique({
        where: { id: head.flashId },
        select: { storageKey: true },
      });
      if (!flash || flash.storageKey !== storageKey) return false;
      const profile = await this.allowed(tx, viewerId, head.flashId, locked.own, now);
      if (!profile) return false;
      // The name the person sees on the author now, read under the locks: the last one they saw.
      const author = locked.own
        ? null
        : await tx.swipeProfile.findUnique({
            where: { userId: locked.ownerId },
            select: { nickname: true },
          });
      await tx.swipeFlashView.update({
        where: { flashId_viewerId: { flashId: head.flashId, viewerId } },
        data: {
          authorName: author?.nickname ?? null,
          servedAt: view.servedAt ?? now,
          tokenHash: null,
          tokenExpiresAt: null,
          listed: !locked.own,
          // A person already listed keeps the name they were listed with; one who was taken off the list
          // (a block) is listed again with the name they have now.
          viewerName: locked.own ? null : view.listed ? view.viewerName : profile.nickname,
        },
      });
      return true;
    }, TX_OPTIONS);
  }
}
