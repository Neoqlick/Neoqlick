import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Prisma } from '../src/generated/prisma/client.js';
import { boot, type Harness } from './notification-centre-harness.js';

/**
 * The block of the migration `notification_centre_switch` (its `switch:begin` .. `switch:end`
 * text, the real one): it deletes what the new tables hold and copies everything again from the
 * old ones. Each run is inside a transaction that is rolled back, so the rows of the tests never
 * reach the other specs.
 */
const migration = readFileSync(
  join(
    import.meta.dirname,
    '..',
    'prisma',
    'migrations',
    '20261218170000_notification_centre_switch',
    'migration.sql',
  ),
  'utf8',
);
const block = migration.slice(
  migration.indexOf('-- switch:begin') + '-- switch:begin'.length,
  migration.indexOf('-- switch:end'),
);
const statements = block
  .split('\n')
  .filter((line) => !line.trim().startsWith('--'))
  .join('\n')
  .split(';')
  .map((statement) => statement.trim())
  .filter((statement) => statement.length > 0);

class Rollback extends Error {}

const DAY = 24 * 60 * 60 * 1000;
const at = (iso: string) => new Date(`2026-${iso}:00Z`);
const device = (userId: string, n: number) => ({
  userId,
  endpoint: `https://push.example.test/${randomUUID()}-${n}`,
  p256dh: 'p',
  auth: 'a',
});

const state = (tx: Prisma.TransactionClient, all: string[]) =>
  Promise.all([
    tx.notification.findMany({ where: { userId: { in: all } }, orderBy: { id: 'asc' } }),
    tx.pushSubscription.findMany({
      where: { userId: { in: all } },
      orderBy: { endpoint: 'asc' },
    }),
    tx.notificationPreference.findMany({
      where: { userId: { in: all } },
      orderBy: [{ userId: 'asc' }, { app: 'asc' }, { kind: 'asc' }],
    }),
    tx.notificationAppSetting.findMany({
      where: { userId: { in: all } },
      orderBy: [{ userId: 'asc' }, { app: 'asc' }],
    }),
  ]);

describe('Notification centre: the switch migration (e2e)', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await boot();
    await h.forget();
  });

  afterAll(async () => {
    await h.close();
  });

  async function copied<T>(
    times: number,
    read: (tx: Prisma.TransactionClient) => Promise<T>,
    between?: (tx: Prisma.TransactionClient) => Promise<void>,
  ): Promise<T> {
    let result: T | undefined;
    try {
      await h.prisma.$transaction(
        async (tx) => {
          for (let run = 0; run < times; run += 1) {
            for (const statement of statements) await tx.$executeRawUnsafe(statement);
            if (run === 0 && between) await between(tx);
          }
          result = await read(tx);
          throw new Rollback();
        },
        { timeout: 60_000 },
      );
    } catch (error) {
      if (!(error instanceof Rollback)) throw error;
    }
    return result as T;
  }

  /** People with the old structures filled in (and a few rows that are not what they should be). */
  async function legacy() {
    const ana = await h.person('Ana', 'FR');
    const bob = await h.person('Bob');
    const dan = await h.person('Dan');
    const all = [ana, bob, dan];
    for (const id of all) {
      await h.prisma.cruisingProfile.create({
        data: {
          userId: id,
          birthYear: 1990,
          termsVersion: '2026-11-30.1',
          acceptedAt: new Date(),
          nickname: h.nick(id),
          favoriteAlerts: id !== dan,
        },
      });
      await h.prisma.videochatProfile.create({
        data: {
          userId: id,
          adultConfirmedAt: new Date(),
          termsVersion: '2026-11-30.1',
          termsAcceptedAt: new Date(),
          nickname: h.nick(id),
          peakAlerts: id === ana,
        },
      });
    }
    const conversation = await h.prisma.cruisingConversation.create({
      data: { userAId: ana, userBId: bob, starterId: ana },
    });
    const note = (
      userId: string,
      kind: 'MESSAGE' | 'WINK',
      data: Prisma.InputJsonValue,
      createdAt: Date,
      readAt: Date | null = null,
    ) => h.prisma.cruisingNotification.create({ data: { userId, kind, data, createdAt, readAt } });
    const notes = {
      message: await note(ana, 'MESSAGE', { conversationId: conversation.id }, at('12-01T10:00')),
      wink: await note(ana, 'WINK', { count: 4 }, at('12-04T10:00')),
      garbage: await note(ana, 'MESSAGE', { conversationId: 'not-an-id' }, at('12-06T12:00')),
      misplaced: await note(
        ana,
        'MESSAGE',
        { conversationId: '012345-6789abcdef-0123-4567-89abcdef' },
        at('12-06T13:00'),
      ),
      noData: await note(bob, 'MESSAGE', {}, at('12-06T14:00')),
    };
    const swipe = await h.prisma.swipePushSubscription.create({
      data: { ...device(ana, 1), locale: 'es' },
    });
    const cruising = await h.prisma.cruisingPushSubscription.create({ data: device(ana, 2) });
    const videochat = await h.prisma.videochatPushSubscription.create({
      data: { ...device(bob, 3), locale: 'xx' },
    });
    return { ana, bob, dan, all, notes, swipe, cruising, videochat };
  }

  it('is one block of statements that the file really contains', () => {
    expect(statements.length).toBeGreaterThan(8);
    expect(
      statements.slice(0, 4).map((statement) => statement.split(' ').slice(0, 3).join(' ')),
    ).toEqual([
      'DELETE FROM "notifications"',
      'DELETE FROM "push_subscriptions"',
      'DELETE FROM "notification_preferences"',
      'DELETE FROM "notification_app_settings"',
    ]);
    // The settings are left alone: the copy never writes them.
    expect(block).not.toMatch(/DELETE FROM "notification_settings"/);
  });

  it('gives the same rows when it runs twice as when it runs once', async () => {
    const { all } = await legacy();
    const once = await copied(1, (tx) => state(tx, all));
    const twice = await copied(2, (tx) => state(tx, all));
    expect(twice).toEqual(once);
    expect(once[0]).toHaveLength(5);
    expect(once[1]).toHaveLength(3);
  });

  it('does not fail on a malformed row, and leaves its actor empty', async () => {
    const { all, notes } = await legacy();
    const [rows] = await copied(1, (tx) => state(tx, all));
    for (const bad of [notes.garbage, notes.misplaced, notes.noData]) {
      expect(rows.find((row) => row.id === bad.id)?.actorId).toBeNull();
    }
    expect(rows.find((row) => row.id === notes.message.id)?.actorId).not.toBeNull();
  });

  it('deletes what the new tables hold: stale rows written since the expand do not survive', async () => {
    const { ana, all } = await legacy();
    const stale = {
      notification: await h.prisma.notification.create({
        data: {
          userId: ana,
          app: 'SWIPE',
          kind: 'MATCH',
          expiresAt: new Date(Date.now() + DAY),
        },
      }),
      device: await h.prisma.pushSubscription.create({
        data: { ...device(ana, 9), originApp: 'SWIPE', locale: 'EN' },
      }),
    };
    await h.prisma.notificationPreference.create({
      data: { userId: ana, app: 'CRUISING', kind: 'WINK', centre: true, push: false },
    });
    const [notifications, devices, preferences] = await copied(1, (tx) => state(tx, all));
    expect(notifications.some((row) => row.id === stale.notification.id)).toBe(false);
    expect(devices.some((row) => row.id === stale.device.id)).toBe(false);
    expect(preferences.some((row) => row.userId === ana && row.kind === 'WINK')).toBe(false);
  });

  it('copies what the old tables say now, so what changed between the two releases is kept', async () => {
    const { ana, bob, dan, all, notes, swipe, cruising } = await legacy();
    // The first release copied; then, with the old release still serving, the old tables changed.
    await h.prisma.cruisingNotification.update({
      where: { id: notes.message.id },
      data: { readAt: at('12-10T10:00') },
    });
    await h.prisma.cruisingNotification.update({
      where: { id: notes.wink.id },
      data: { data: { count: 9 } },
    });
    await h.prisma.cruisingPushSubscription.delete({ where: { id: cruising.id } });
    await h.prisma.cruisingProfile.update({
      where: { userId: bob },
      data: { favoriteAlerts: false },
    });
    await h.prisma.videochatProfile.update({ where: { userId: bob }, data: { peakAlerts: true } });
    const [notifications, devices, preferences, apps] = await copied(1, (tx) => state(tx, all));
    expect(notifications.find((row) => row.id === notes.message.id)?.readAt?.toISOString()).toBe(
      at('12-10T10:00').toISOString(),
    );
    expect(notifications.find((row) => row.id === notes.wink.id)?.data).toEqual({ count: 9 });
    expect(devices.map((row) => row.endpoint)).not.toContain(cruising.endpoint);
    expect(devices.map((row) => row.endpoint)).toContain(swipe.endpoint);
    const choice = (userId: string, kind: string) =>
      preferences.find((row) => row.userId === userId && row.kind === kind);
    expect(choice(bob, 'FAVORITE_ACTIVITY')).toMatchObject({ push: false });
    expect(choice(dan, 'SAFETY_ALERT')).toMatchObject({ push: false });
    expect(choice(ana, 'FAVORITE_ACTIVITY')).toBeUndefined();
    expect(choice(bob, 'PEAK_TIME')).toMatchObject({ push: true });
    // Ana's Cruising device went, so Cruising's switch is not on for her; Swipe's is.
    expect(apps.filter((row) => row.userId === ana).map((row) => row.app)).toEqual(['SWIPE']);
  });

  it('keeps at most 10 devices a person, the oldest dropped, and deletes the dropped ones from the old tables too', async () => {
    const me = await h.person('Many');
    const made: { endpoint: string }[] = [];
    for (let i = 0; i < 12; i += 1) {
      const row = { ...device(me, i), createdAt: new Date(Date.UTC(2026, 11, 1, 10, 0, i)) };
      made.push(row);
      if (i % 3 === 0) await h.prisma.cruisingPushSubscription.create({ data: row });
      else await h.prisma.swipePushSubscription.create({ data: { ...row, locale: 'en' } });
    }
    const [, devices] = await copied(1, (tx) => state(tx, [me]));
    expect(devices).toHaveLength(10);
    const kept = devices.map((row) => row.endpoint);
    expect(kept).not.toContain(made[0]!.endpoint);
    expect(kept).not.toContain(made[1]!.endpoint);
    expect(kept).toContain(made[2]!.endpoint);
    // Run twice, the same ten stay.
    const [, again] = await copied(2, (tx) => state(tx, [me]));
    expect(again.map((row) => row.endpoint)).toEqual(kept);
    // The dropped endpoints go from the old tables too, so a revert does not bring them back.
    const oldEndpoints = await copied(1, async (tx) => [
      ...(await tx.cruisingPushSubscription.findMany({ where: { userId: me } })),
      ...(await tx.swipePushSubscription.findMany({ where: { userId: me } })),
    ]);
    expect(oldEndpoints.map((row) => row.endpoint).toSorted()).toEqual(kept);
    // Outside the transaction (rolled back) the old tables still hold their twelve.
    expect(
      (await h.prisma.cruisingPushSubscription.count({ where: { userId: me } })) +
        (await h.prisma.swipePushSubscription.count({ where: { userId: me } })),
    ).toBe(12);
    // The switch of an app whose devices are all dropped stays on.
    const dropped = await h.person('Dropped');
    await h.prisma.cruisingPushSubscription.create({
      data: { ...device(dropped, 1), createdAt: new Date(Date.UTC(2026, 11, 1)) },
    });
    for (let i = 0; i < 10; i += 1) {
      await h.prisma.swipePushSubscription.create({
        data: {
          ...device(dropped, 10 + i),
          locale: 'en',
          createdAt: new Date(Date.UTC(2026, 11, 2, 0, 0, i)),
        },
      });
    }
    const [, left, , apps] = await copied(1, (tx) => state(tx, [dropped]));
    expect(left.every((row) => row.originApp === 'SWIPE')).toBe(true);
    expect(apps.map((row) => row.app).toSorted()).toEqual(['CRUISING', 'SWIPE']);
  });

  it('never touches the settings (zone, quiet hours, limit)', async () => {
    const { ana, all } = await legacy();
    await h.prisma.notificationSettings.create({
      data: { userId: ana, timeZone: 'Europe/Madrid', dailyLimit: 7 },
    });
    await copied(1, (tx) => state(tx, all));
    expect(
      await h.prisma.notificationSettings.findUnique({ where: { userId: ana } }),
    ).toMatchObject({ timeZone: 'Europe/Madrid', dailyLimit: 7 });
  });
});
