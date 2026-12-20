import { Injectable } from '@nestjs/common';
import type {
  SwipeAppealStatus,
  SwipeModerationNoticeKind,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { activeWhere } from '../adult/adult.repository.js';
import { lockAccounts } from '../adult/pair-lock.js';
import { isSuspended } from './swipe-allowed.js';
import { restoredStatus } from './swipe-flash-mod.rules.js';

const SIX_MONTHS_MS = 180 * 24 * 60 * 60 * 1000;

export interface NewModerationNotice {
  userId: string;
  kind: SwipeModerationNoticeKind;
  flashRef?: string | null;
  highlightId?: string | null;
  blockedHash?: string | null;
  reason?: string | null;
  ruleText: string;
  automatic?: boolean;
  facts: string;
}

/** Persistence for Swipe moderation notices and member appeals. */
@Injectable()
export class SwipeNoticesRepository {
  constructor(private readonly prisma: PrismaService) {}

  hasSwipeProfile(userId: string): Promise<boolean> {
    return this.prisma.swipeProfile
      .count({ where: { userId }, take: 1 })
      .then((count) => count > 0);
  }

  findUserForMail(userId: string) {
    return this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, locale: true, isActive: true },
    });
  }

  createNotice(input: NewModerationNotice, now: Date) {
    return this.prisma.swipeModerationNotice.create({
      data: {
        userId: input.userId,
        kind: input.kind,
        flashRef: input.flashRef ?? null,
        highlightId: input.highlightId ?? null,
        blockedHash: input.blockedHash ?? null,
        reason: input.automatic ? null : (input.reason ?? null),
        ruleText: input.ruleText.slice(0, 500),
        automatic: input.automatic ?? false,
        facts: input.facts.slice(0, 1000),
        createdAt: now,
        appealUntil: new Date(now.getTime() + SIX_MONTHS_MS),
      },
    });
  }

  listUserNotices(userId: string) {
    return this.prisma.swipeModerationNotice.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: 100,
      include: {
        appeal: {
          select: {
            id: true,
            message: true,
            status: true,
            answer: true,
            createdAt: true,
            reviewedAt: true,
          },
        },
      },
    });
  }

  findNoticeForUser(noticeId: string, userId: string) {
    return this.prisma.swipeModerationNotice.findFirst({
      where: { id: noticeId, userId },
      include: { appeal: { select: { id: true } } },
    });
  }

  createAppeal(userId: string, noticeId: string, message: string, now: Date) {
    return this.prisma.swipeAppeal.create({
      data: { userId, noticeId, message, createdAt: now },
    });
  }

  listAdminAppeals(status: SwipeAppealStatus) {
    return this.prisma.swipeAppeal.findMany({
      where: { status },
      orderBy: { createdAt: status === 'OPEN' ? 'asc' : 'desc' },
      take: 100,
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            swipeProfile: { select: { nickname: true } },
          },
        },
        notice: true,
        reviewedBy: { select: { id: true, name: true } },
      },
    });
  }

  findAppeal(id: string) {
    return this.prisma.swipeAppeal.findUnique({
      where: { id },
      include: { notice: true },
    });
  }

  /**
   * Accepts an open appeal inside a transaction: marks the appeal ACCEPTED, marks the notice
   * reversed, unblocks `blockedHash` if present, and restores the Flash if it is still eligible
   * (file present, not expired, no open case, owner not suspended).
   */
  /** The person and kind of an appeal that is still open, or null. */
  async openAppealOf(
    appealId: string,
  ): Promise<{ userId: string; kind: SwipeModerationNoticeKind } | null> {
    const row = await this.prisma.swipeAppeal.findUnique({
      where: { id: appealId },
      include: { notice: { select: { kind: true } } },
    });
    return row && row.status === 'OPEN' ? { userId: row.userId, kind: row.notice.kind } : null;
  }

  async acceptAppeal(
    appealId: string,
    actorId: string,
    answer: string | null,
    now: Date,
  ): Promise<
    | {
        ok: true;
        userId: string;
        kind: SwipeModerationNoticeKind;
        flashRef: string | null;
        restoredFlash: boolean;
        unblockedHash: string | null;
      }
    | { ok: false }
  > {
    const existing = await this.prisma.swipeAppeal.findUnique({
      where: { id: appealId },
      include: { notice: true },
    });
    if (!existing || existing.status !== 'OPEN') return { ok: false };

    return this.prisma.$transaction(async (tx) => {
      if (!(await lockAccounts(tx, existing.userId, existing.userId))) return { ok: false };
      await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${existing.userId}::uuid FOR UPDATE`;

      const { count } = await tx.swipeAppeal.updateMany({
        where: { id: appealId, status: 'OPEN' },
        data: { status: 'ACCEPTED', answer, reviewedById: actorId, reviewedAt: now },
      });
      if (count === 0) return { ok: false };

      await tx.swipeModerationNotice.update({
        where: { id: existing.noticeId },
        data: { reversedAt: now },
      });

      let unblockedHash: string | null = null;
      if (existing.notice.blockedHash) {
        const deleted = await tx.swipeBlockedHash.deleteMany({
          where: { hash: existing.notice.blockedHash },
        });
        if (deleted.count > 0) unblockedHash = existing.notice.blockedHash;
      }

      let restoredFlash = false;
      if (
        (existing.notice.kind === 'FLASH_HIDDEN' || existing.notice.kind === 'FLASH_REMOVED') &&
        existing.notice.flashRef
      ) {
        const flash = await tx.swipeFlash.findUnique({
          where: { ref: existing.notice.flashRef },
        });
        if (flash && flash.ownerId === existing.userId) {
          await tx.$queryRaw`SELECT id FROM swipe_flashes WHERE id = ${flash.id}::uuid FOR UPDATE`;
          const fresh = await tx.swipeFlash.findUnique({ where: { id: flash.id } });
          // A Flash hidden after it had ended (an archived one) comes back as ended, with its
          // archive date: the same exception as the team's restore, never LIVE.
          const endedHidden = fresh?.status === 'HIDDEN' && fresh.endedAt !== null;
          if (
            fresh &&
            (fresh.status === 'HIDDEN' || fresh.status === 'REMOVED') &&
            fresh.storageKey !== null &&
            (fresh.expiresAt > now || endedHidden)
          ) {
            const [openReports, openTakedowns, profile, shared] = await Promise.all([
              tx.swipeReport.count({ where: { flashId: fresh.id, status: 'OPEN' }, take: 1 }),
              tx.swipeTakedown.count({ where: { flashId: fresh.id, status: 'OPEN' }, take: 1 }),
              tx.swipeProfile.findUnique({ where: { userId: existing.userId } }),
              tx.adultSuspension.count({
                where: { userId: existing.userId, ...activeWhere(now) },
                take: 1,
              }),
            ]);
            const suspended = isSuspended(profile, now) || shared > 0;
            if (openReports === 0 && openTakedowns === 0 && !suspended) {
              await tx.swipeFlash.update({
                where: { id: fresh.id },
                data: endedHidden
                  ? {
                      status: restoredStatus(fresh),
                      hiddenCause: null,
                      restoredAt: now,
                      reviewedAt: now,
                      reviewedById: actorId,
                    }
                  : {
                      status: 'LIVE',
                      hiddenCause: null,
                      endedAt: null,
                      endReason: null,
                      fileKeepUntil: null,
                      restoredAt: now,
                      reviewedAt: now,
                      reviewedById: actorId,
                    },
              });
              restoredFlash = true;
            }
          }
        }
      }

      // A Destacado the team hid: the accepted appeal shows it again.
      if (existing.notice.highlightId) {
        await tx.swipeHighlight.updateMany({
          where: { id: existing.notice.highlightId, ownerId: existing.userId },
          data: { hiddenByTeam: false },
        });
      }

      return {
        ok: true,
        userId: existing.userId,
        kind: existing.notice.kind,
        flashRef: existing.notice.flashRef,
        restoredFlash,
        unblockedHash,
      };
    });
  }

  async rejectAppeal(
    appealId: string,
    actorId: string,
    answer: string,
    now: Date,
  ): Promise<{ userId: string; flashRef: string | null } | null> {
    const existing = await this.prisma.swipeAppeal.findUnique({
      where: { id: appealId },
      include: { notice: { select: { flashRef: true } } },
    });
    if (!existing || existing.status !== 'OPEN') return null;
    const { count } = await this.prisma.swipeAppeal.updateMany({
      where: { id: appealId, status: 'OPEN' },
      data: { status: 'REJECTED', answer, reviewedById: actorId, reviewedAt: now },
    });
    if (count === 0) return null;
    return { userId: existing.userId, flashRef: existing.notice.flashRef };
  }
}
