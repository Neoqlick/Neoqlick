import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import type { AdultApp } from '../../generated/prisma/enums.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { NotificationData } from './notification.rules.js';

/** A Prisma client inside one of the centre's transactions. */
export type Db = Prisma.TransactionClient;

export interface NewNotification {
  userId: string;
  app: AdultApp;
  kind: string;
  actorId: string | null;
  data: NotificationData;
  groupKey: string | null;
  createdAt: Date;
  expiresAt: Date;
}

/** The centre's rows: the entries, a person's preferences and settings, and the day counter. */
@Injectable()
export class NotificationsRepository {
  constructor(private readonly prisma: PrismaService) {}

  transaction<T>(work: (db: Db) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(work);
  }

  /**
   * Whether either of two people blocked the other. A block is made in the three apps at once, but
   * every table is read so that a row left by an older release still counts.
   */
  async blockedBetween(db: Db, a: string, b: string): Promise<boolean> {
    const pair = {
      OR: [
        { blockerId: a, blockedId: b },
        { blockerId: b, blockedId: a },
      ],
    };
    const counts = await Promise.all([
      db.cruisingBlock.count({ where: pair }),
      db.swipeBlock.count({ where: pair }),
      db.videochatBlock.count({ where: pair }),
    ]);
    return counts.some((count) => count > 0);
  }

  /** Serialises the writers of one folding entry, so two events never add two rows. */
  async lockGroup(db: Db, userId: string, groupKey: string): Promise<void> {
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`neoqlick:notification:${userId}:${groupKey}`}, 0))`;
  }

  /** The kind's `centre` choice when the person changed it; undefined: the default. */
  async centreChoice(
    db: Db,
    userId: string,
    app: AdultApp,
    kind: string,
  ): Promise<boolean | undefined> {
    const row = await db.notificationPreference.findUnique({
      where: { userId_app_kind: { userId, app, kind } },
      select: { centre: true },
    });
    return row?.centre;
  }

  /** The unread entry of a group, if there is one. */
  unreadInGroup(db: Db, userId: string, app: AdultApp, groupKey: string) {
    return db.notification.findFirst({
      where: { userId, app, groupKey, readAt: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, data: true },
    });
  }

  /** A new event folded into an unread entry: its data, its latest actor and its dates move. */
  refresh(
    db: Db,
    id: string,
    change: { data: NotificationData; actorId: string | null; createdAt: Date; expiresAt: Date },
  ) {
    return db.notification.update({
      where: { id },
      data: {
        data: change.data as Prisma.InputJsonValue,
        actorId: change.actorId,
        createdAt: change.createdAt,
        expiresAt: change.expiresAt,
      },
      select: { id: true },
    });
  }

  insert(db: Db, row: NewNotification) {
    return db.notification.create({
      data: { ...row, data: row.data as Prisma.InputJsonValue },
      select: { id: true },
    });
  }

  /** Keeps a person's newest `max` entries (all apps) and deletes the rest. */
  async trim(db: Db, userId: string, max: number): Promise<number> {
    return db.$executeRaw`
      DELETE FROM notifications AS n
      USING (
        SELECT id FROM notifications
        WHERE user_id = ${userId}::uuid
        ORDER BY created_at DESC, id DESC
        OFFSET ${max}
        FOR UPDATE SKIP LOCKED
      ) AS old
      WHERE n.id = old.id`;
  }

  settingsOf(userId: string) {
    return this.prisma.notificationSettings.findUnique({ where: { userId } });
  }

  /** Creates the person's settings row (first change or first subscription) or updates the zone. */
  saveTimeZone(userId: string, timeZone: string) {
    return this.prisma.notificationSettings.upsert({
      where: { userId },
      create: { userId, timeZone },
      update: { timeZone },
    });
  }

  /**
   * Reserves one push of `day` (the person's local day, or the UTC day without a zone), atomically:
   * the settings row is created by the first reservation, a new day starts again at one, and a day
   * that is full gives nothing. False: the limit is reached. `IS DISTINCT FROM` and not `<>`, so a
   * row that never counted (a null day) starts.
   */
  async reservePush(userId: string, day: string): Promise<boolean> {
    const changed = await this.prisma.$executeRaw`
      INSERT INTO notification_settings AS s (user_id, pushed_day, pushed_count)
      VALUES (${userId}::uuid, ${day}::date, 1)
      ON CONFLICT (user_id) DO UPDATE
      SET pushed_count = CASE WHEN s.pushed_day = ${day}::date THEN s.pushed_count + 1 ELSE 1 END,
          pushed_day = ${day}::date
      WHERE s.pushed_day IS DISTINCT FROM ${day}::date OR s.pushed_count < s.daily_limit`;
    return changed > 0;
  }

  /** Gives back a reservation of `day` when no device accepted the push. */
  async releasePush(userId: string, day: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE notification_settings
      SET pushed_count = pushed_count - 1
      WHERE user_id = ${userId}::uuid AND pushed_day = ${day}::date AND pushed_count > 0`;
  }
}
