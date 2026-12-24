import { Injectable } from '@nestjs/common';
import { NotificationCentreService } from '../notifications/notification-centre.service.js';
import { NotificationPushService } from '../notifications/notification-push.service.js';
import type { NotificationData } from '../notifications/notification.rules.js';
import { NotificationsRepository } from '../notifications/notifications.repository.js';
import type { PushSubscriptionInput } from './swipe.schemas.js';

export type SwipePushKind = 'MATCH' | 'MESSAGE' | 'LOVED' | 'LIVE_STARTED' | 'LIVE_REMINDER';

/**
 * Swipe's way into the notification centre and Web Push of the three apps: a thin caller of the
 * shared services (the devices, the checks and the discreet text are theirs). The entry is written
 * for anyone who entered Swipe; only the push is gated by good standing.
 */
@Injectable()
export class SwipePushService {
  constructor(
    private readonly push: NotificationPushService,
    private readonly centre: NotificationCentreService,
    private readonly repository: NotificationsRepository,
  ) {}

  /** The VAPID public key browsers subscribe with; null while notifications are off. */
  get publicKey(): string | null {
    return this.push.publicKey;
  }

  /** This browser's device for Swipe's host (the website's `PUT /swipe/push`, the old route). */
  subscribe(userId: string, input: PushSubscriptionInput): Promise<void> {
    return this.centre.subscribe(userId, 'SWIPE', {
      endpoint: input.endpoint,
      keys: input.keys,
      locale: input.locale,
    });
  }

  unsubscribe(userId: string, endpoint: string): Promise<void> {
    return this.centre.unsubscribe(userId, endpoint);
  }

  /**
   * Tells `userId` about `kind` from `actorId`: the entry (folded per match for a message) and,
   * when `push` is true, the push, within the push service's rules. Never throws.
   */
  async notify(
    userId: string,
    actorId: string,
    kind: SwipePushKind,
    data: NotificationData = {},
    options: { push?: boolean; now?: Date } = {},
  ): Promise<void> {
    const input = { userId, app: 'SWIPE' as const, kind, actorId, data, now: options.now };
    if (options.push === false) await this.push.createOnly(input);
    else await this.push.notify(input);
  }

  /** A chat was opened: its folded "new message" entry is read. */
  async readMatch(userId: string, matchId: string, now = new Date()): Promise<void> {
    await this.repository.markGroupRead(userId, 'SWIPE', `message:${matchId}`, now);
  }
}
