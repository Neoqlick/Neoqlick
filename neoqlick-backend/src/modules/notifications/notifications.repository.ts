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

  /** Whether either blocked the other, read now (outside any transaction). */
  blockedNow(a: string, b: string): Promise<boolean> {
    return this.blockedBetween(this.prisma, a, b);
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

  // ---- Reading the centre ----------------------------------------------------------------------

  /** A person's unexpired entries, newest first, one past `take` to know whether more follow. */
  list(
    userId: string,
    filter: {
      app?: AdultApp;
      unread?: boolean;
      before?: { createdAt: Date; id: string };
      take: number;
      now: Date;
    },
  ) {
    const and: Prisma.NotificationWhereInput[] = [];
    if (filter.before) {
      and.push({
        OR: [
          { createdAt: { lt: filter.before.createdAt } },
          { createdAt: filter.before.createdAt, id: { lt: filter.before.id } },
        ],
      });
    }
    return this.prisma.notification.findMany({
      where: {
        userId,
        expiresAt: { gt: filter.now },
        ...(filter.app ? { app: filter.app } : {}),
        ...(filter.unread ? { readAt: null } : {}),
        ...(and.length > 0 ? { AND: and } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: filter.take,
      select: {
        id: true,
        app: true,
        kind: true,
        data: true,
        actorId: true,
        readAt: true,
        createdAt: true,
      },
    });
  }

  /** The unread, unexpired entries of a person, counted by app. */
  async unreadByApp(userId: string, now: Date): Promise<Record<AdultApp, number>> {
    const rows = await this.prisma.notification.groupBy({
      by: ['app'],
      where: { userId, readAt: null, expiresAt: { gt: now } },
      _count: { _all: true },
    });
    const counts: Record<AdultApp, number> = { CRUISING: 0, SWIPE: 0, VIDEOCHAT: 0 };
    for (const row of rows) counts[row.app] = row._count._all;
    return counts;
  }

  /** Marks some of the caller's own entries read; an id that is not theirs is ignored. */
  async markRead(userId: string, ids: string[], now: Date): Promise<number> {
    return (
      await this.prisma.notification.updateMany({
        where: { userId, id: { in: ids }, readAt: null },
        data: { readAt: now },
      })
    ).count;
  }

  async markAllRead(userId: string, app: AdultApp | undefined, now: Date): Promise<number> {
    return (
      await this.prisma.notification.updateMany({
        where: { userId, readAt: null, ...(app ? { app } : {}) },
        data: { readAt: now },
      })
    ).count;
  }

  /** A conversation was opened: its folded entry of this app is read. */
  async markGroupRead(userId: string, app: AdultApp, groupKey: string, now: Date): Promise<void> {
    await this.prisma.notification.updateMany({
      where: { userId, app, groupKey, readAt: null },
      data: { readAt: now },
    });
  }

  /** Deletes a person's entries of a kind (the visits, when they turn visits off). */
  async deleteKind(userId: string, app: AdultApp, kind: string): Promise<void> {
    await this.prisma.notification.deleteMany({ where: { userId, app, kind } });
  }

  /** What a push needs to know about its entry, read again just before sending. */
  entry(id: string) {
    return this.prisma.notification.findUnique({
      where: { id },
      select: {
        id: true,
        userId: true,
        app: true,
        kind: true,
        actorId: true,
        data: true,
        readAt: true,
        expiresAt: true,
      },
    });
  }

  /**
   * Deletes the entries of one call (its `INCOMING_CALL`, or its `MISSED_CALL`), whoever they
   * are for. The call's id is in `data`, never anything else of it.
   */
  async deleteCallEntries(
    callId: string,
    userId: string,
    kind: 'INCOMING_CALL' | 'MISSED_CALL',
  ): Promise<number> {
    const result = await this.prisma.notification.deleteMany({
      where: {
        userId,
        kind,
        app: { in: ['SWIPE', 'CRUISING'] },
        data: { path: ['callId'], equals: callId },
      },
    });
    return result.count;
  }

  async markPushed(id: string, now: Date): Promise<void> {
    await this.prisma.notification.updateMany({ where: { id }, data: { pushedAt: now } });
  }

  /**
   * The names the person who reads may be told: the actors' names in an app, only for those who
   * entered it, are not suspended there and have no block with the reader in any app.
   */
  async actorNames(
    viewerId: string,
    app: AdultApp,
    actorIds: string[],
    now: Date,
  ): Promise<Map<string, string>> {
    if (actorIds.length === 0) return new Map();
    const where = { userId: { in: actorIds }, nickname: { not: null } };
    const select = {
      userId: true,
      nickname: true,
      suspendedAt: true,
      suspendedUntil: true,
    } as const;
    const rows =
      app === 'CRUISING'
        ? await this.prisma.cruisingProfile.findMany({ where, select })
        : app === 'SWIPE'
          ? await this.prisma.swipeProfile.findMany({ where, select })
          : await this.prisma.videochatProfile.findMany({ where, select });
    const open = rows.filter(
      (row) => !row.suspendedAt || (row.suspendedUntil !== null && row.suspendedUntil <= now),
    );
    const pair = (id: string) => ({
      OR: [
        { blockerId: viewerId, blockedId: id },
        { blockerId: id, blockedId: viewerId },
      ],
    });
    const named = new Map<string, string>();
    for (const row of open) {
      const blocks = await Promise.all([
        this.prisma.cruisingBlock.count({ where: pair(row.userId) }),
        this.prisma.swipeBlock.count({ where: pair(row.userId) }),
        this.prisma.videochatBlock.count({ where: pair(row.userId) }),
      ]);
      if (blocks.every((count) => count === 0) && row.nickname) {
        named.set(row.userId, row.nickname);
      }
    }
    return named;
  }

  /** The apps a person has entered (they have a profile there). */
  async enteredApps(userId: string): Promise<AdultApp[]> {
    const [cruising, swipe, videochat] = await Promise.all([
      this.prisma.cruisingProfile.findUnique({ where: { userId }, select: { userId: true } }),
      this.prisma.swipeProfile.findUnique({ where: { userId }, select: { userId: true } }),
      this.prisma.videochatProfile.findUnique({ where: { userId }, select: { userId: true } }),
    ]);
    const apps: AdultApp[] = [];
    if (cruising) apps.push('CRUISING');
    if (swipe) apps.push('SWIPE');
    if (videochat) apps.push('VIDEOCHAT');
    return apps;
  }

  /** The rules version a person accepted in an app and whether they are suspended there now. */
  async standing(
    userId: string,
    app: AdultApp,
    now: Date,
  ): Promise<{ termsVersion: string; suspended: boolean } | null> {
    const select = { termsVersion: true, suspendedAt: true, suspendedUntil: true } as const;
    const where = { userId };
    const profile =
      app === 'CRUISING'
        ? await this.prisma.cruisingProfile.findUnique({ where, select })
        : app === 'SWIPE'
          ? await this.prisma.swipeProfile.findUnique({ where, select })
          : await this.prisma.videochatProfile.findUnique({ where, select });
    if (!profile) return null;
    const suspended =
      profile.suspendedAt !== null &&
      (profile.suspendedUntil === null || profile.suspendedUntil > now);
    return { termsVersion: profile.termsVersion, suspended };
  }

  // ---- Preferences ------------------------------------------------------------------------------

  preferencesOf(userId: string) {
    return this.prisma.notificationPreference.findMany({ where: { userId } });
  }

  appSettingsOf(userId: string) {
    return this.prisma.notificationAppSetting.findMany({ where: { userId } });
  }

  // ---- Cleanup and blocks -----------------------------------------------------------------------

  /** Deletes up to `batch` expired entries; how many went. */
  async deleteExpired(now: Date, batch: number): Promise<number> {
    return this.prisma.$executeRaw`
      DELETE FROM notifications
      WHERE id IN (
        SELECT id FROM notifications WHERE expires_at < ${now} ORDER BY expires_at LIMIT ${batch}
        FOR UPDATE SKIP LOCKED
      )`;
  }

  /**
   * Deletes up to `batch` rows of Cruising's old centre older than 30 days (until the contract
   * step drops the table; nothing writes it now, so it only holds the copied rows).
   */
  async deleteOldCruising(before: Date, batch: number): Promise<number> {
    return this.prisma.$executeRaw`
      DELETE FROM cruising_notifications
      WHERE id IN (
        SELECT id FROM cruising_notifications WHERE created_at < ${before} ORDER BY created_at LIMIT ${batch}
        FOR UPDATE SKIP LOCKED
      )`;
  }

  /**
   * A block between two people: every entry between them goes, in all apps and both directions,
   * and the counted entries that have no actor lose what the blocked person contributed
   * (an entry that reaches zero goes). Inside the block's transaction, after the pair lock.
   */
  async clearBetween(db: Db, a: string, b: string, now: Date, recount: boolean): Promise<void> {
    await db.notification.deleteMany({
      where: {
        OR: [
          { userId: a, actorId: b },
          { userId: b, actorId: a },
        ],
      },
    });
    if (!recount) return;
    const since = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    for (const [recipient, other] of [
      [a, b],
      [b, a],
    ] as const) {
      const winks = await db.cruisingWink.count({
        where: { senderId: other, recipientId: recipient, createdAt: { gt: since } },
      });
      if (winks > 0) {
        await this.takeOff(db, { userId: recipient, app: 'CRUISING', kind: 'WINK' }, winks);
      }
      const views = await db.cruisingProfileView.findMany({
        where: { viewerId: other, viewedId: recipient },
        select: { day: true },
      });
      for (const view of views) {
        await this.takeOff(
          db,
          {
            userId: recipient,
            app: 'CRUISING',
            kind: 'VISITS',
            groupKey: `visits:${view.day.toISOString().slice(0, 10)}`,
          },
          1,
        );
      }
    }
  }

  /** Lowers the count of the unread entries that match, deleting those that reach zero. */
  private async takeOff(
    db: Db,
    where: { userId: string; app: AdultApp; kind: string; groupKey?: string },
    by: number,
  ): Promise<void> {
    const rows = await db.notification.findMany({ where: { ...where, readAt: null } });
    for (const row of rows) {
      const current = Number((row.data as { count?: unknown } | null)?.count) || 0;
      if (current - by <= 0) {
        await db.notification.delete({ where: { id: row.id } });
      } else {
        await db.notification.update({
          where: { id: row.id },
          data: { data: { ...(row.data as object), count: current - by } },
        });
      }
    }
  }
}
