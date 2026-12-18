import { Injectable, Logger } from '@nestjs/common';
import type { AdultApp } from '../../generated/prisma/enums.js';
import { lockAccounts, lockPair } from '../adult/pair-lock.js';
import { kindSpec } from './notification-catalogue.js';
import {
  dataFits,
  expiresAtFor,
  localDay,
  MAX_NOTIFICATIONS,
  mergeData,
  type NotificationData,
} from './notification.rules.js';
import { NotificationsRepository } from './notifications.repository.js';

export interface CreateNotification {
  userId: string;
  app: AdultApp;
  kind: string;
  /** The other person, only for the kinds that name one (null or absent for the others). */
  actorId?: string | null;
  data?: NotificationData;
  now?: Date;
}

export type CreateResult =
  | { outcome: 'created' | 'folded'; id: string }
  | { outcome: 'skipped'; reason: 'blocked' | 'centre-off' | 'invalid' | 'missing' | 'failed' };

/**
 * The one way an entry reaches the centre. Every producer calls `create` after its own transaction
 * has committed: it runs in a transaction of its own, writes nothing when one person blocked the
 * other, and never throws, so a failure never fails or rolls back the action that caused it.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(private readonly repository: NotificationsRepository) {}

  async create(input: CreateNotification): Promise<CreateResult> {
    try {
      return await this.write(input);
    } catch (error) {
      this.logger.error(`Notification not written: ${String(error)}`);
      return { outcome: 'skipped', reason: 'failed' };
    }
  }

  private async write(input: CreateNotification): Promise<CreateResult> {
    const now = input.now ?? new Date();
    const entry = kindSpec(input.app, input.kind);
    const actorId = input.actorId ?? null;
    if (
      !entry ||
      (actorId !== null && !entry.actor) ||
      (actorId === null && entry.actor === 'required') ||
      actorId === input.userId
    ) {
      this.logger.error(`Notification refused: ${input.app} ${input.kind} (kind or actor)`);
      return { outcome: 'skipped', reason: 'invalid' };
    }
    const parsed = entry.data.safeParse(input.data ?? {});
    if (!parsed.success || !dataFits(parsed.data)) {
      this.logger.error(`Notification refused: ${input.app} ${input.kind} (data)`);
      return { outcome: 'skipped', reason: 'invalid' };
    }
    const data = parsed.data;
    const groupKey = entry.group(data, localDay(now, 'UTC'));
    return this.repository.transaction(async (db): Promise<CreateResult> => {
      // The one lock order: the pair lock, then the accounts' rows (so a deletion in flight is over
      // before this write and none starts until it ends), then the rest. A block that lands between
      // the event and this write is seen by the re-read below, one that lands after deletes the row.
      if (actorId) await lockPair(db, input.userId, actorId);
      if (!(await lockAccounts(db, input.userId, actorId ?? input.userId))) {
        return { outcome: 'skipped', reason: 'missing' };
      }
      if (actorId && (await this.repository.blockedBetween(db, input.userId, actorId))) {
        return { outcome: 'skipped', reason: 'blocked' };
      }
      // A mandatory kind's centre switch cannot be off, whatever a row says.
      if (!entry.mandatory) {
        const centre = await this.repository.centreChoice(db, input.userId, input.app, input.kind);
        if (centre === false) return { outcome: 'skipped', reason: 'centre-off' };
      }
      const expiresAt = expiresAtFor(now);
      if (groupKey) {
        await this.repository.lockGroup(db, input.userId, groupKey);
        const unread = await this.repository.unreadInGroup(db, input.userId, input.app, groupKey);
        if (unread) {
          const folded = await this.repository.refresh(db, unread.id, {
            data: mergeData(entry.counted, unread.data, data),
            actorId,
            createdAt: now,
            expiresAt,
          });
          return { outcome: 'folded', id: folded.id };
        }
      }
      const created = await this.repository.insert(db, {
        userId: input.userId,
        app: input.app,
        kind: input.kind,
        actorId,
        data: mergeData(entry.counted, null, data),
        groupKey,
        createdAt: now,
        expiresAt,
      });
      await this.repository.trim(db, input.userId, MAX_NOTIFICATIONS);
      return { outcome: 'created', id: created.id };
    });
  }

  /**
   * Reserves one push of the person's day: the local day when a zone was sent, the UTC day when
   * not. Returns the day reserved (to give back), or null when the limit is reached. Kinds the
   * limit does not apply to never call it.
   */
  async reservePush(userId: string, now = new Date()): Promise<string | null> {
    const settings = await this.repository.settingsOf(userId);
    const day = localDay(now, settings?.timeZone ?? 'UTC');
    return (await this.repository.reservePush(userId, day)) ? day : null;
  }

  /** Gives the reservation of `day` back when no device accepted the push. */
  async releasePush(userId: string, day: string): Promise<void> {
    await this.repository.releasePush(userId, day);
  }
}
