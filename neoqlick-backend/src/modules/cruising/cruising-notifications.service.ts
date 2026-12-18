import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service.js';
import { NotificationPushService } from '../notifications/notification-push.service.js';
import { NotificationsRepository } from '../notifications/notifications.repository.js';
import { CruisingNotificationsRepository } from './cruising-notifications.repository.js';
import {
  MAX_NOTIFICATIONS,
  NOTIFICATION_KINDS,
  utcDay,
  VISIT_KEEP_MS,
  WINK_KEEP_MS,
  type NotificationData,
  type NotificationKind,
} from './cruising-notifications.rules.js';
import { CruisingRepository } from './cruising.repository.js';

export interface CruisingNotificationView {
  id: string;
  kind: NotificationKind;
  /** Ids, a status or a count: never a text or a person. */
  data: NotificationData;
  /** The spot it is about, while it is LIVE (only for the member it was written for). */
  spot: { slug: string; name: string } | null;
  read: boolean;
  at: string;
}

/** What a producer says about the entries it writes. */
export interface NotifyOptions {
  /** The other person, for the kinds that name one (a message's sender, an album's owner). */
  actorId?: string | null;
  /**
   * The members whose push the producer lets through (its own channel rule); absent: every member
   * is pushed to, through the checks of the push service.
   */
  pushTo?: ReadonlySet<string>;
}

/**
 * Cruising's way into the notification centre of the three apps. `notify` is the one helper every
 * event goes through, next to the email it already sends (and also when the member has none); it
 * never throws. The old per-app table is no longer written.
 */
/** How many members are written to at once by one event. */
export const NOTIFY_CONCURRENCY = 8;

@Injectable()
export class CruisingNotificationsService {
  private readonly logger = new Logger(CruisingNotificationsService.name);

  constructor(
    private readonly notifications: CruisingNotificationsRepository,
    private readonly centre: NotificationsRepository,
    private readonly push: NotificationPushService,
    private readonly repository: CruisingRepository,
    private readonly config: AppConfigService,
  ) {}

  /** Tells one member (see `notifyMany`). */
  notify(
    userId: string,
    kind: NotificationKind,
    data: NotificationData = {},
    now = new Date(),
    options: NotifyOptions = {},
  ): Promise<void> {
    return this.notifyMany([userId], kind, data, now, options);
  }

  /**
   * Writes the notification for each member (an unread one of the same group is brought to the top
   * instead, its count added) and pushes it, within the push service's rules.
   */
  async notifyMany(
    userIds: string[],
    kind: NotificationKind,
    data: NotificationData = {},
    now = new Date(),
    options: NotifyOptions = {},
  ): Promise<void> {
    const queue = [...new Set(userIds)];
    const work = async (): Promise<void> => {
      for (let userId = queue.shift(); userId !== undefined; userId = queue.shift()) {
        try {
          const input = {
            userId,
            app: 'CRUISING' as const,
            kind,
            actorId: options.actorId ?? null,
            data,
            now,
          };
          if (!options.pushTo || options.pushTo.has(userId)) await this.push.notify(input);
          else await this.push.createOnly(input);
        } catch (error) {
          this.logger.error(`Cruising notification not written: ${String(error)}`);
        }
      }
    };
    // A few at a time: a spot's audience can be large, and each one is a few queries.
    await Promise.all(Array.from({ length: Math.min(NOTIFY_CONCURRENCY, queue.length) }, work));
  }

  /** A conversation was opened: its "new messages" notification is read. */
  async readConversation(userId: string, conversationId: string, now = new Date()): Promise<void> {
    await this.centre.markGroupRead(userId, 'CRUISING', `message:${conversationId}`, now);
  }

  /** The visits notifications go when the member turns visits off. */
  async clearVisits(userId: string): Promise<void> {
    await this.centre.deleteKind(userId, 'CRUISING', 'VISITS');
  }

  private async entered(userId: string): Promise<void> {
    const profile = await this.repository.findProfile(userId);
    if (!profile || profile.termsVersion !== this.config.cruisingTermsVersion) {
      throw new ForbiddenException('Confirm your age and accept the rules first');
    }
  }

  /** The old centre's answer (`GET /cruising/notifications`): my entries of Cruising, unread count. */
  async list(
    userId: string,
    now = new Date(),
  ): Promise<{ items: CruisingNotificationView[]; unread: number }> {
    await this.entered(userId);
    const rows = (
      await this.centre.list(userId, { app: 'CRUISING', take: MAX_NOTIFICATIONS, now })
    ).filter((row) => (NOTIFICATION_KINDS as readonly string[]).includes(row.kind));
    const spotIds = [
      ...new Set(
        rows.flatMap((row) => {
          const spotId = (row.data as NotificationData | null)?.spotId;
          return typeof spotId === 'string' ? [spotId] : [];
        }),
      ),
    ];
    const spots = new Map(
      (await this.notifications.spotsByIds(spotIds))
        .filter((spot) => spot.status === 'LIVE')
        .map((spot) => [spot.id, { slug: spot.slug, name: spot.name }]),
    );
    const items = rows.map((row): CruisingNotificationView => {
      const data = (row.data ?? {}) as NotificationData;
      return {
        id: row.id,
        kind: row.kind as NotificationKind,
        data,
        spot: typeof data.spotId === 'string' ? (spots.get(data.spotId) ?? null) : null,
        read: row.readAt !== null,
        at: row.createdAt.toISOString(),
      };
    });
    return { items, unread: items.filter((item) => !item.read).length };
  }

  /** Marks the given notifications, or all of Cruising's, read. */
  async markRead(userId: string, ids: string[] | undefined, now = new Date()): Promise<void> {
    await this.entered(userId);
    if (ids) await this.centre.markRead(userId, ids, now);
    else await this.centre.markAllRead(userId, 'CRUISING', now);
  }

  /**
   * The hourly cleanup of what stays Cruising's: winks and visits after 30 days. The centre's
   * entries are cleaned by the centre.
   */
  async cleanup(now = new Date()): Promise<void> {
    try {
      await this.notifications.deleteWinksBefore(new Date(now.getTime() - WINK_KEEP_MS));
      await this.notifications.deleteViewsBefore(utcDay(new Date(now.getTime() - VISIT_KEEP_MS)));
    } catch (error) {
      this.logger.error(`Cruising notification cleanup failed: ${String(error)}`);
    }
  }
}
