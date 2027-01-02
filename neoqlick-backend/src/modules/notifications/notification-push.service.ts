import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import webpush from 'web-push';
import { toAccountLocale } from '../../common/schemas/common.schemas.js';
import { AppConfigService } from '../../config/app-config.service.js';
import type { AdultApp } from '../../generated/prisma/enums.js';
import { effectiveChoice, kindSpec } from './notification-catalogue.js';
import {
  PUSH_BODY,
  PUSH_TITLE,
  pushPath,
  pushPayload,
  type PushPayload,
} from './notification-copy.js';
import { NotificationDevicesRepository } from './notification-devices.repository.js';
import { termsVersionOf } from './notification-terms.js';
import { inQuietHours } from './notification.rules.js';
import { NotificationsRepository } from './notifications.repository.js';
import {
  NotificationsService,
  type CreateNotification,
  type CreateResult,
} from './notifications.service.js';

/** The kinds somebody waits to answer: a short life. */
const SHORT_LIVED = new Set(['INCOMING_CALL', 'GROUP_INVITE']);
const FIVE_MINUTES = 5 * 60;
const SIX_HOURS = 6 * 60 * 60;
/** A late alert for a Live that is on air is worse than none: the push waits 10 minutes at most. */
const TEN_MINUTES = 10 * 60;

/** How long the push service may hold a push of a kind for a device that is off. */
function pushTtl(kind: string): number {
  if (SHORT_LIVED.has(kind)) return FIVE_MINUTES;
  return kind === 'LIVE_STARTED' || kind === 'LIVE_REMINDER' ? TEN_MINUTES : SIX_HOURS;
}

/** A device to notify. */
export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/**
 * The one place where a notification becomes a push, for the three apps. The checks run in a fixed
 * order and a push held back by one of them is not queued: the entry is in the centre, which is the
 * record. Never throws.
 */
@Injectable()
export class NotificationPushService {
  private readonly logger = new Logger(NotificationPushService.name);

  constructor(
    private readonly repository: NotificationsRepository,
    private readonly devices: NotificationDevicesRepository,
    private readonly notifications: NotificationsService,
    private readonly config: AppConfigService,
  ) {}

  /** The VAPID public key browsers subscribe with; null while push is off. */
  get publicKey(): string | null {
    return this.config.vapid?.publicKey ?? null;
  }

  get enabled(): boolean {
    return this.config.vapid !== undefined;
  }

  /** Writes the entry without pushing it (the producer let no push through). */
  createOnly(input: CreateNotification): Promise<CreateResult> {
    return this.notifications.create(input);
  }

  /** Writes the entry (or folds into the unread one) and pushes it. */
  async notify(input: CreateNotification): Promise<CreateResult> {
    const result = await this.notifications.create(input);
    if (result.outcome === 'created' || result.outcome === 'folded') {
      await this.push(result.id, input.now);
    }
    return result;
  }

  /** Pushes one entry through the checks; true when at least one device accepted it. */
  async push(entryId: string, now = new Date()): Promise<boolean> {
    const vapid = this.config.vapid;
    if (!vapid) return false;
    let reserved: { userId: string; day: string } | null = null;
    let accepted = 0;
    try {
      const entry = await this.repository.entry(entryId);
      const spec = entry && kindSpec(entry.app, entry.kind);
      if (!entry || !spec || !spec.pushable) return false;
      // 1. Good standing in the entry's app: current terms, not suspended.
      const standing = await this.repository.standing(entry.userId, entry.app, now);
      if (
        !standing ||
        standing.suspended ||
        standing.termsVersion !== termsVersionOf(this.config, entry.app)
      ) {
        return false;
      }
      // 2. The app's push switch and the kind's push.
      const [appSetting, preferences] = await Promise.all([
        this.devices.appSetting(entry.userId, entry.app),
        this.repository.preferencesOf(entry.userId),
      ]);
      const row = preferences.find((pref) => pref.app === entry.app && pref.kind === entry.kind);
      if (!appSetting?.pushOn || !effectiveChoice(spec, row).push) return false;
      // 3. No block either way, read now.
      if (entry.actorId && (await this.repository.blockedNow(entry.userId, entry.actorId))) {
        return false;
      }
      // 4. The entry still exists, is unread and has not expired.
      const fresh = await this.repository.entry(entryId);
      if (!fresh || fresh.readAt !== null || fresh.expiresAt <= now) return false;
      // 5. Quiet hours, unless urgent.
      const settings = await this.repository.settingsOf(entry.userId);
      if (
        !spec.urgent &&
        inQuietHours(now, {
          timeZone: settings?.timeZone ?? null,
          quietEnabled: settings?.quietEnabled ?? false,
          quietFrom: settings?.quietFrom ?? '23:00',
          quietTo: settings?.quietTo ?? '08:00',
        })
      ) {
        return false;
      }
      // 7. The devices of the entry's own app and the app host's, which the three share.
      const devices = await this.devices.devicesFor(entry.userId, entry.app);
      if (devices.length === 0) return false;
      // 6. The day's limit, for the kinds it applies to (reserved before sending, given back when
      //    no device accepts).
      if (spec.limited && !spec.urgent) {
        const day = await this.notifications.reservePush(entry.userId, now);
        if (!day) return false;
        reserved = { userId: entry.userId, day };
      }
      // 8. Send.
      const options = {
        vapidDetails: vapid,
        TTL: pushTtl(entry.kind),
        urgency: spec.urgent ? ('high' as const) : ('normal' as const),
      };
      const results = await Promise.all(
        devices.map(async (device) => {
          const payload = pushPayload(entry, toAccountLocale(device.locale), device.appHost);
          const ok = await this.deliver(device, JSON.stringify(payload), options);
          if (ok) await this.devices.markAccepted(device.id, now);
          return ok;
        }),
      );
      accepted = results.filter(Boolean).length;
      if (accepted > 0) await this.repository.markPushed(entry.id, now);
      return accepted > 0;
    } catch (error) {
      this.logger.error(`Push not sent: ${String(error)}`);
      return false;
    } finally {
      if (reserved && accepted === 0) {
        await this.notifications.releasePush(reserved.userId, reserved.day).catch(() => undefined);
      }
    }
  }

  /**
   * A push with no entry in the centre (a timer's reminder, a check-up reminder): good standing,
   * the app's switch, quiet hours unless urgent and a device that receives the app; the same
   * discreet text. No kind, so no day limit. Never throws; returns how many devices accepted.
   */
  async direct(
    userId: string,
    app: AdultApp,
    options: { urgent: boolean; ttl: number; path: string },
    now = new Date(),
  ): Promise<number> {
    const vapid = this.config.vapid;
    if (!vapid) return 0;
    try {
      const standing = await this.repository.standing(userId, app, now);
      if (
        !standing ||
        standing.suspended ||
        standing.termsVersion !== termsVersionOf(this.config, app)
      ) {
        return 0;
      }
      if (!(await this.devices.appSetting(userId, app))?.pushOn) return 0;
      if (!options.urgent && (await this.inQuiet(userId, now))) return 0;
      const devices = await this.devices.devicesFor(userId, app);
      const tag = `nq-${randomUUID()}`;
      const requestOptions = {
        vapidDetails: vapid,
        TTL: options.ttl,
        urgency: options.urgent ? ('high' as const) : ('normal' as const),
      };
      const results = await Promise.all(
        devices.map(async (device) => {
          const locale = toAccountLocale(device.locale);
          const payload: PushPayload = {
            title: PUSH_TITLE,
            body: PUSH_BODY[locale],
            url: pushPath(app, locale, options.path, device.appHost),
            tag,
          };
          const ok = await this.deliver(device, JSON.stringify(payload), requestOptions);
          if (ok) await this.devices.markAccepted(device.id, now);
          return ok;
        }),
      );
      return results.filter(Boolean).length;
    } catch (error) {
      this.logger.error(`Push not sent: ${String(error)}`);
      return 0;
    }
  }

  private async inQuiet(userId: string, now: Date): Promise<boolean> {
    const settings = await this.repository.settingsOf(userId);
    return inQuietHours(now, {
      timeZone: settings?.timeZone ?? null,
      quietEnabled: settings?.quietEnabled ?? false,
      quietFrom: settings?.quietFrom ?? '23:00',
      quietTo: settings?.quietTo ?? '08:00',
    });
  }

  /** Sends one notification (the only network call; tests replace it). */
  send(target: PushTarget, payload: string, options: webpush.RequestOptions): Promise<unknown> {
    return webpush.sendNotification(
      { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } },
      payload,
      options,
    );
  }

  private async deliver(
    target: PushTarget,
    payload: string,
    options: webpush.RequestOptions,
  ): Promise<boolean> {
    try {
      await this.send(target, payload, options);
      return true;
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) {
        await this.devices.removeByEndpoint(target.endpoint).catch(() => undefined);
      } else {
        this.logger.warn(`Push failed (${status ?? 'network'})`);
      }
      return false;
    }
  }
}
