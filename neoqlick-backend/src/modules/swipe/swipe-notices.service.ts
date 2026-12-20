import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { toApiLocale } from '../../common/schemas/common.schemas.js';
import type { AuthUser } from '../../common/types/auth-user.js';
import { AppConfigService } from '../../config/app-config.service.js';
import type {
  SwipeAppealStatus,
  SwipeModerationNoticeKind,
} from '../../generated/prisma/client.js';
import { ActivityService } from '../activity/activity.service.js';
import { MailService } from '../mail/mail.service.js';
import { isUniqueViolation } from '../../common/unique-violation.js';
import { swipeDecisionEmail, type ModerationEmailKind } from './swipe-emails.js';
import { SwipeNoticesRepository, type NewModerationNotice } from './swipe-notices.repository.js';
import type { CreateAppealInput } from './swipe-social-ops.schemas.js';

const KIND_TO_EMAIL: Record<SwipeModerationNoticeKind, ModerationEmailKind> = {
  FLASH_HIDDEN: 'flash-hidden',
  FLASH_RESTORED: 'flash-restored',
  FLASH_REMOVED: 'flash-removed',
  NOW_HIDDEN: 'now-hidden',
  LIVE_ENDED: 'live-ended',
  PHOTO_REMOVED: 'photo-removed',
  SUSPENDED: 'suspended',
};

/**
 * Moderation notices (statements of reasons), decision emails (always sent regardless of
 * suspension or `emailAlerts`), and member appeals.
 */
@Injectable()
export class SwipeNoticesService {
  private readonly logger = new Logger(SwipeNoticesService.name);

  constructor(
    private readonly repository: SwipeNoticesRepository,
    private readonly mail: MailService,
    private readonly activity: ActivityService,
    private readonly config: AppConfigService,
  ) {}

  /** Sends a decision email regardless of suspension or `emailAlerts`. */
  async notifyDecision(
    userId: string,
    kind: ModerationEmailKind,
    options: { reason?: string | null; ref?: string | null } = {},
  ): Promise<void> {
    const user = await this.repository.findUserForMail(userId);
    if (!user?.isActive) return;
    const message = swipeDecisionEmail(user.email, toApiLocale(user.locale), kind, {
      reason: options.reason ?? null,
      ref: options.ref ?? null,
      swipeUrl: this.config.webappUrl('swipe'),
      siteUrl: this.config.siteUrl,
    });
    this.mail.send(message).catch((error: unknown) => {
      this.logger.error(`Swipe decision email (${kind}) not sent: ${String(error)}`);
    });
  }

  /**
   * Records a `SwipeModerationNotice` and sends its decision email (set `skipEmail: true` for
   * shared suspensions where `adultNoticeEmail` already sends — no double email).
   */
  async recordNotice(
    input: NewModerationNotice,
    options: { skipEmail?: boolean; now?: Date } = {},
  ): Promise<void> {
    const now = options.now ?? new Date();
    try {
      await this.repository.createNotice(input, now);
    } catch (error) {
      this.logger.error(`Could not create moderation notice (${input.kind}): ${String(error)}`);
      return;
    }
    if (!options.skipEmail) {
      await this.notifyDecision(input.userId, KIND_TO_EMAIL[input.kind], {
        reason: input.automatic ? null : (input.reason ?? null),
        ref: input.flashRef ?? null,
      });
    }
  }

  // ---- Member routes (no entry gate: they work while suspended or on old terms) -----------------

  async myNotices(userId: string) {
    if (!(await this.repository.hasSwipeProfile(userId))) {
      throw new NotFoundException('Swipe profile not found');
    }
    const rows = await this.repository.listUserNotices(userId);
    return {
      items: rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        flashRef: row.flashRef,
        reason: row.reason,
        ruleText: row.ruleText,
        automatic: row.automatic,
        facts: row.facts,
        reversedAt: row.reversedAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
        appealUntil: row.appealUntil.toISOString(),
        appeal: row.appeal
          ? {
              id: row.appeal.id,
              message: row.appeal.message,
              status: row.appeal.status,
              answer: row.appeal.answer,
              createdAt: row.appeal.createdAt.toISOString(),
              reviewedAt: row.appeal.reviewedAt?.toISOString() ?? null,
            }
          : null,
      })),
    };
  }

  async createAppeal(userId: string, input: CreateAppealInput, now = new Date()) {
    if (!(await this.repository.hasSwipeProfile(userId))) {
      throw new NotFoundException('Swipe profile not found');
    }
    const notice = await this.repository.findNoticeForUser(input.noticeId, userId);
    if (!notice) throw new NotFoundException('Moderation notice not found');
    if (notice.appeal) throw new ConflictException('You have already appealed this notice');
    if (notice.appealUntil <= now) {
      throw new ConflictException('The 6-month appeal window for this notice has closed');
    }
    try {
      const appeal = await this.repository.createAppeal(userId, notice.id, input.message, now);
      return {
        id: appeal.id,
        noticeId: appeal.noticeId,
        status: appeal.status,
        createdAt: appeal.createdAt.toISOString(),
      };
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('You have already appealed this notice');
      }
      throw error;
    }
  }

  // ---- Admin routes ------------------------------------------------------------------------------

  async adminAppeals(status: SwipeAppealStatus) {
    const rows = await this.repository.listAdminAppeals(status);
    return {
      items: rows.map((row) => ({
        id: row.id,
        message: row.message,
        status: row.status,
        answer: row.answer,
        createdAt: row.createdAt.toISOString(),
        reviewedAt: row.reviewedAt?.toISOString() ?? null,
        reviewedBy: row.reviewedBy,
        user: {
          id: row.user.id,
          name: row.user.name,
          email: row.user.email,
          nickname: row.user.swipeProfile?.nickname ?? null,
        },
        notice: {
          id: row.notice.id,
          kind: row.notice.kind,
          flashRef: row.notice.flashRef,
          blockedHash: row.notice.blockedHash,
          reason: row.notice.reason,
          ruleText: row.notice.ruleText,
          automatic: row.notice.automatic,
          facts: row.notice.facts,
          createdAt: row.notice.createdAt.toISOString(),
        },
      })),
    };
  }

  async acceptAppeal(
    actor: AuthUser,
    appealId: string,
    answer: string | undefined,
    liftSuspension: (actor: AuthUser, userId: string, now: Date, reason: string) => Promise<void>,
    now = new Date(),
    assertLiftAllowed?: (userId: string, now: Date) => Promise<void>,
  ): Promise<void> {
    // A reported possible-minor case needs a confirmation this route cannot carry: refuse before
    // the appeal is marked, so it stays open and the lift is made from the Adult route.
    const open = await this.repository.openAppealOf(appealId);
    if (open?.kind === 'SUSPENDED' && assertLiftAllowed) await assertLiftAllowed(open.userId, now);
    const result = await this.repository.acceptAppeal(appealId, actor.id, answer || null, now);
    if (!result.ok) throw new NotFoundException('No open appeal');

    if (result.kind === 'SUSPENDED') {
      try {
        await liftSuspension(actor, result.userId, now, answer || 'Appeal accepted');
      } catch (error) {
        if (!(error instanceof NotFoundException)) throw error;
      }
    }

    if (result.unblockedHash) {
      await this.activity.record(actor, {
        action: 'swipe.hash_unblocked',
        targetId: result.unblockedHash,
        targetLabel: result.unblockedHash,
      });
    }

    await this.activity.record(actor, {
      action: 'swipe.appeal_accepted',
      targetId: appealId,
      targetLabel: result.flashRef ?? result.kind,
      details: { kind: result.kind, restoredFlash: result.restoredFlash },
    });

    await this.notifyDecision(result.userId, 'appeal-accepted', {
      reason: answer || null,
      ref: result.flashRef,
    });
  }

  async rejectAppeal(
    actor: AuthUser,
    appealId: string,
    answer: string,
    now = new Date(),
  ): Promise<void> {
    const result = await this.repository.rejectAppeal(appealId, actor.id, answer, now);
    if (!result) throw new NotFoundException('No open appeal');

    await this.activity.record(actor, {
      action: 'swipe.appeal_rejected',
      targetId: appealId,
      targetLabel: result.flashRef ?? appealId.slice(0, 8),
      details: { answer },
    });

    await this.notifyDecision(result.userId, 'appeal-rejected', {
      reason: answer,
      ref: result.flashRef,
    });
  }
}
