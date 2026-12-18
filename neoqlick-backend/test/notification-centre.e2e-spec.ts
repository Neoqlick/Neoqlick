import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NotificationData } from '../src/modules/notifications/notification.rules.js';
import { lockPair } from '../src/modules/adult/pair-lock.js';
import { boot, type Harness } from './notification-centre-harness.js';

const DAY = 24 * 60 * 60 * 1000;

const device = (userId: string, originApp: 'CRUISING' | 'SWIPE' | 'VIDEOCHAT', n = 0) => ({
  userId,
  endpoint: `https://push.example.test/${randomUUID()}-${n}`,
  p256dh: 'p',
  auth: 'a',
  originApp,
  locale: 'EN' as const,
});

describe('Notification centre: data (e2e)', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await boot();
    await h.forget();
  });

  afterAll(async () => {
    await h.close();
  });

  const rows = (userId: string) =>
    h.prisma.notification.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } });

  it('expires an entry 30 days after it was created, read or not', async () => {
    const me = await h.person('Me');
    const now = new Date('2026-12-01T10:00:00Z');
    const result = await h.service.create({
      userId: me,
      app: 'CRUISING',
      kind: 'MEDIA_REMOVED',
      now,
    });
    expect(result.outcome).toBe('created');
    const [row] = await rows(me);
    expect(row!.createdAt.toISOString()).toBe(now.toISOString());
    expect(row!.expiresAt.getTime() - row!.createdAt.getTime()).toBe(30 * DAY);
    expect(row!.readAt).toBeNull();
  });

  it('folds an unread entry: data merged, dates moved, latest actor, no new row', async () => {
    const me = await h.person('Me');
    const a = await h.person('A');
    const b = await h.person('B');
    const conversationId = randomUUID();
    const first = new Date('2026-12-01T10:00:00Z');
    const later = new Date('2026-12-02T10:00:00Z');
    const created = await h.service.create({
      userId: me,
      app: 'CRUISING',
      kind: 'MESSAGE',
      actorId: a,
      data: { conversationId },
      now: first,
    });
    const folded = await h.service.create({
      userId: me,
      app: 'CRUISING',
      kind: 'MESSAGE',
      actorId: b,
      data: { conversationId },
      now: later,
    });
    expect(created.outcome).toBe('created');
    expect(folded).toEqual({
      outcome: 'folded',
      id: created.outcome === 'created' ? created.id : '',
    });
    const all = await rows(me);
    expect(all).toHaveLength(1);
    expect(all[0]!.createdAt.toISOString()).toBe(later.toISOString());
    expect(all[0]!.expiresAt.toISOString()).toBe(
      new Date(later.getTime() + 30 * DAY).toISOString(),
    );
    expect(all[0]!.actorId).toBe(b);
    expect(all[0]!.groupKey).toBe(`message:${conversationId}`);
  });

  it('adds up a counted kind and starts again once the entry was read', async () => {
    const me = await h.person('Me');
    const now = new Date('2026-12-01T10:00:00Z');
    for (let i = 0; i < 3; i += 1) {
      await h.service.create({
        userId: me,
        app: 'CRUISING',
        kind: 'WINK',
        data: { count: 1 },
        now: new Date(now.getTime() + i),
      });
    }
    const [wink] = await rows(me);
    expect(wink!.data).toEqual({ count: 3 });
    await h.prisma.notification.update({ where: { id: wink!.id }, data: { readAt: now } });
    await h.service.create({ userId: me, app: 'CRUISING', kind: 'WINK', data: { count: 1 }, now });
    const all = await rows(me);
    expect(all).toHaveLength(2);
    expect(all.map((row) => row.data)).toEqual(
      expect.arrayContaining([{ count: 3 }, { count: 1 }]),
    );
  });

  it('does not fold two apps together, or two people', async () => {
    const me = await h.person('Me');
    const other = await h.person('Other');
    const actorId = await h.person('Actor');
    const id = randomUUID();
    const swipe = { app: 'SWIPE' as const, kind: 'MESSAGE', actorId, data: { matchId: id } };
    await h.service.create({ userId: me, ...swipe });
    await h.service.create({
      userId: me,
      app: 'CRUISING',
      kind: 'MESSAGE',
      actorId,
      data: { conversationId: id },
    });
    await h.service.create({ userId: other, ...swipe });
    expect(await rows(me)).toHaveLength(2);
    expect(await rows(other)).toHaveLength(1);
  });

  it('two events at once under one key make one entry', async () => {
    const me = await h.person('Me');
    await Promise.all(
      Array.from({ length: 8 }, () =>
        h.service.create({ userId: me, app: 'CRUISING', kind: 'WINK', data: { count: 1 } }),
      ),
    );
    const all = await rows(me);
    expect(all).toHaveLength(1);
    expect(all[0]!.data).toEqual({ count: 8 });
  });

  it('keeps at most 200 entries a person, the oldest go first, all apps together', async () => {
    const me = await h.person('Me');
    const start = new Date('2026-12-01T00:00:00Z').getTime();
    await h.prisma.notification.createMany({
      data: Array.from({ length: 200 }, (_, i) => ({
        userId: me,
        app: i % 2 === 0 ? ('CRUISING' as const) : ('SWIPE' as const),
        kind: 'MATCH',
        data: { i },
        createdAt: new Date(start + i * 1000),
        expiresAt: new Date(start + i * 1000 + 30 * DAY),
      })),
    });
    await h.service.create({
      userId: me,
      app: 'CRUISING',
      kind: 'MEDIA_REMOVED',
      now: new Date(start + 500 * 1000),
    });
    const all = await rows(me);
    expect(all).toHaveLength(200);
    expect(all.some((row) => row.kind === 'MEDIA_REMOVED')).toBe(true);
    // The oldest one (i = 0) is gone, the second oldest stays.
    expect(all.some((row) => (row.data as { i?: number }).i === 0)).toBe(false);
    expect(all.some((row) => (row.data as { i?: number }).i === 1)).toBe(true);
  });

  it("refuses data outside the kind's schema and writes nothing", async () => {
    const me = await h.person('Me');
    const conversationId = randomUUID();
    const refused: NotificationData[] = [
      { conversationId, text: 'hello' },
      { conversationId: 'Ana wrote to you' },
      {},
    ];
    for (const data of refused) {
      expect(
        await h.service.create({ userId: me, app: 'CRUISING', kind: 'MESSAGE', data }),
      ).toEqual({
        outcome: 'skipped',
        reason: 'invalid',
      });
    }
    expect(await rows(me)).toHaveLength(0);
  });

  it("honours the person's centre switch except for a mandatory kind", async () => {
    const me = await h.person('Me');
    await h.prisma.notificationPreference.createMany({
      data: [
        { userId: me, app: 'CRUISING', kind: 'WINK', centre: false, push: false },
        { userId: me, app: 'CRUISING', kind: 'MEDIA_REMOVED', centre: false, push: false },
      ],
    });
    expect(
      await h.service.create({ userId: me, app: 'CRUISING', kind: 'WINK', data: { count: 1 } }),
    ).toEqual({ outcome: 'skipped', reason: 'centre-off' });
    const mandatory = await h.service.create({
      userId: me,
      app: 'CRUISING',
      kind: 'MEDIA_REMOVED',
    });
    expect(mandatory.outcome).toBe('created');
    expect(await rows(me)).toHaveLength(1);
  });

  describe('blocks', () => {
    it("writes nothing when one blocked the other, in either direction and in any app's table", async () => {
      const me = await h.person('Me');
      const them = await h.person('Them');
      const third = await h.person('Third');
      const input = (actorId: string) => ({
        userId: me,
        app: 'SWIPE' as const,
        kind: 'MATCH',
        actorId,
        data: { matchId: randomUUID() },
      });
      expect((await h.service.create(input(them))).outcome).toBe('created');
      // Each app's table counts, whoever made the block.
      await h.prisma.swipeBlock.create({ data: { blockerId: them, blockedId: me } });
      await h.prisma.cruisingBlock.create({ data: { blockerId: me, blockedId: third } });
      expect(await h.service.create(input(them))).toEqual({
        outcome: 'skipped',
        reason: 'blocked',
      });
      expect(await h.service.create(input(third))).toEqual({
        outcome: 'skipped',
        reason: 'blocked',
      });
      const fourth = await h.person('Fourth');
      await h.prisma.videochatBlock.create({ data: { blockerId: fourth, blockedId: me } });
      expect(await h.service.create(input(fourth))).toEqual({
        outcome: 'skipped',
        reason: 'blocked',
      });
      expect(await rows(me)).toHaveLength(1);
    });

    it('waits for a block that is being made and then sees it (the pair lock)', async () => {
      const me = await h.person('Me');
      const them = await h.person('Them');
      let created: Promise<unknown> | undefined;
      await h.prisma.$transaction(async (tx) => {
        await lockPair(tx, me, them);
        created = h.service.create({
          userId: me,
          app: 'CRUISING',
          kind: 'MESSAGE',
          actorId: them,
          data: { conversationId: randomUUID() },
        });
        // The write is queued behind the lock: it cannot finish while the block is uncommitted.
        const early = await Promise.race([
          created,
          new Promise((resolve) => setTimeout(() => resolve('waiting'), 600)),
        ]);
        expect(early).toBe('waiting');
        await tx.cruisingBlock.create({ data: { blockerId: them, blockedId: me } });
      });
      expect(await created).toEqual({ outcome: 'skipped', reason: 'blocked' });
      expect(await rows(me)).toHaveLength(0);
    });

    it('skips, not fails, for an account that no longer exists', async () => {
      const me = await h.person('Me');
      const gone = randomUUID();
      expect(
        await h.service.create({ userId: gone, app: 'CRUISING', kind: 'MEDIA_REMOVED' }),
      ).toEqual({ outcome: 'skipped', reason: 'missing' });
      expect(
        await h.service.create({
          userId: me,
          app: 'SWIPE',
          kind: 'MATCH',
          actorId: gone,
          data: { matchId: randomUUID() },
        }),
      ).toEqual({ outcome: 'skipped', reason: 'missing' });
      expect(await rows(me)).toHaveLength(0);
    });

    it('refuses an actor on a kind that names nobody', async () => {
      const me = await h.person('Me');
      const them = await h.person('Them');
      expect(
        await h.service.create({
          userId: me,
          app: 'CRUISING',
          kind: 'WINK',
          actorId: them,
          data: { count: 1 },
        }),
      ).toEqual({ outcome: 'skipped', reason: 'invalid' });
    });
  });

  it('is deleted with the account, also the entries about the person', async () => {
    const me = await h.person('Me');
    const them = await h.person('Them');
    await h.service.create({
      userId: me,
      app: 'SWIPE',
      kind: 'MATCH',
      actorId: them,
      data: { matchId: randomUUID() },
    });
    await h.service.create({ userId: them, app: 'CRUISING', kind: 'MEDIA_REMOVED' });
    await h.prisma.user.delete({ where: { id: them } });
    expect(await rows(me)).toHaveLength(0);
    expect(await rows(them)).toHaveLength(0);
  });
});

describe('Notification centre: the day counter (e2e)', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await boot();
  });

  afterAll(async () => {
    await h.close();
  });

  const count = async (userId: string) =>
    (await h.prisma.notificationSettings.findUniqueOrThrow({ where: { userId } })).pushedCount;

  it('works without a zone: the first reservation creates the row, counts by the UTC day, default limit', async () => {
    const me = await h.person('Me');
    expect(await h.repository.settingsOf(me)).toBeNull();
    const late = new Date('2026-12-18T23:30:00Z');
    expect(await h.service.reservePush(me, late)).toBe('2026-12-18');
    const settings = await h.repository.settingsOf(me);
    expect(settings).toMatchObject({
      timeZone: null,
      quietEnabled: false,
      dailyLimit: 50,
      pushedCount: 1,
    });
    expect(settings?.pushedDay?.toISOString().slice(0, 10)).toBe('2026-12-18');
    // The next UTC day starts again at one.
    expect(await h.service.reservePush(me, new Date('2026-12-19T00:30:00Z'))).toBe('2026-12-19');
    expect(await count(me)).toBe(1);
  });

  it('creates the row once when many reservations race for a person with none', async () => {
    const me = await h.person('Me');
    const now = new Date('2026-12-18T11:00:00Z');
    const results = await Promise.all(
      Array.from({ length: 60 }, () => h.service.reservePush(me, now)),
    );
    expect(results.filter(Boolean)).toHaveLength(50);
    expect(await count(me)).toBe(50);
  });

  it('holds the next push at the limit, releases a reservation and starts a new local day', async () => {
    const me = await h.person('Me');
    await h.repository.saveTimeZone(me, 'Europe/Madrid');
    await h.prisma.notificationSettings.update({ where: { userId: me }, data: { dailyLimit: 5 } });
    const noon = new Date('2026-12-18T11:00:00Z');
    for (let i = 0; i < 5; i += 1) expect(await h.service.reservePush(me, noon)).toBe('2026-12-18');
    expect(await h.service.reservePush(me, noon)).toBeNull();
    expect(await count(me)).toBe(5);
    // A failed send gives its place back.
    await h.service.releasePush(me, '2026-12-18');
    expect(await count(me)).toBe(4);
    expect(await h.service.reservePush(me, noon)).toBe('2026-12-18');
    // 23:30 UTC is already the next day in Madrid: the count starts again at one.
    const nextDay = new Date('2026-12-18T23:30:00Z');
    expect(await h.service.reservePush(me, nextDay)).toBe('2026-12-19');
    expect(await count(me)).toBe(1);
    // A release of a day that is over changes nothing.
    await h.service.releasePush(me, '2026-12-18');
    expect(await count(me)).toBe(1);
  });

  it('never lets two pushes at once pass the limit', async () => {
    const me = await h.person('Me');
    await h.repository.saveTimeZone(me, 'UTC');
    await h.prisma.notificationSettings.update({ where: { userId: me }, data: { dailyLimit: 5 } });
    const now = new Date('2026-12-18T11:00:00Z');
    const results = await Promise.all(
      Array.from({ length: 20 }, () => h.service.reservePush(me, now)),
    );
    expect(results.filter(Boolean)).toHaveLength(5);
    expect(await count(me)).toBe(5);
  });

  it('is not changed by folding, the cap or deleting entries', async () => {
    const me = await h.person('Me');
    await h.repository.saveTimeZone(me, 'UTC');
    const now = new Date('2026-12-18T11:00:00Z');
    expect(await h.service.reservePush(me, now)).toBe('2026-12-18');
    await h.service.create({ userId: me, app: 'CRUISING', kind: 'WINK', data: { count: 1 }, now });
    await h.service.create({ userId: me, app: 'CRUISING', kind: 'WINK', data: { count: 1 }, now });
    await h.prisma.notification.deleteMany({ where: { userId: me } });
    expect(await count(me)).toBe(1);
  });

  it('keeps the limit between 5 and 100 and quiet hours as a clock time', async () => {
    const me = await h.person('Me');
    await h.repository.saveTimeZone(me, 'UTC');
    for (const dailyLimit of [4, 101]) {
      await expect(
        h.prisma.notificationSettings.update({ where: { userId: me }, data: { dailyLimit } }),
      ).rejects.toThrow(/notification_settings/);
    }
    await expect(
      h.prisma.notificationSettings.update({ where: { userId: me }, data: { quietFrom: '25:00' } }),
    ).rejects.toThrow(/notification_settings/);
    const settings = await h.repository.settingsOf(me);
    expect(settings).toMatchObject({
      quietEnabled: false,
      quietFrom: '23:00',
      quietTo: '08:00',
      dailyLimit: 50,
    });
  });
});

describe('Notification centre: push devices (e2e)', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await boot();
  });

  afterAll(async () => {
    await h.close();
  });

  it('keeps one endpoint per browser, moving it to the last signed-in account', async () => {
    const a = await h.person('A');
    const b = await h.person('B');
    const first = device(a, 'CRUISING');
    await h.devices.addDevice(first);
    await h.devices.addDevice({ ...first, userId: b });
    expect(await h.devices.devicesOf(a)).toHaveLength(0);
    expect(await h.devices.devicesOf(b)).toHaveLength(1);
  });

  it('keeps at most 10 devices a person, the oldest goes', async () => {
    const me = await h.person('Me');
    const added: ReturnType<typeof device>[] = [];
    for (let i = 0; i < 11; i += 1) {
      const row = device(me, i % 2 === 0 ? 'CRUISING' : 'SWIPE', i);
      added.push(row);
      await h.devices.addDevice(row);
      // createdAt has millisecond precision and orders the oldest.
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const kept = await h.devices.devicesOf(me);
    expect(kept).toHaveLength(10);
    expect(kept.some((row) => row.endpoint === added[0]!.endpoint)).toBe(false);
  });

  it("switching an app's push off deletes only that origin's devices and no kind row", async () => {
    const me = await h.person('Me');
    await h.devices.addDevice(device(me, 'CRUISING'));
    await h.devices.addDevice(device(me, 'SWIPE'));
    await h.devices.setPushOn(me, 'CRUISING', true);
    await h.devices.setPushOn(me, 'SWIPE', true);
    await h.prisma.notificationPreference.create({
      data: { userId: me, app: 'CRUISING', kind: 'WINK', centre: true, push: false },
    });
    await h.devices.setPushOn(me, 'CRUISING', false);
    expect((await h.devices.devicesOf(me)).map((row) => row.originApp)).toEqual(['SWIPE']);
    expect((await h.devices.appSetting(me, 'CRUISING'))?.pushOn).toBe(false);
    expect((await h.devices.appSetting(me, 'SWIPE'))?.pushOn).toBe(true);
    expect(await h.prisma.notificationPreference.count({ where: { userId: me } })).toBe(1);
    // Adding a device never touches the kind rows or the switch.
    await h.devices.addDevice(device(me, 'CRUISING'));
    expect((await h.devices.appSetting(me, 'CRUISING'))?.pushOn).toBe(false);
    expect(await h.prisma.notificationPreference.count({ where: { userId: me } })).toBe(1);
  });

  it('removes a device by endpoint, and by id only for its owner', async () => {
    const me = await h.person('Me');
    const other = await h.person('Other');
    const mine = device(me, 'VIDEOCHAT');
    const saved = await h.devices.addDevice(mine);
    expect(await h.devices.removeOwned(other, saved.id)).toBe(0);
    expect(await h.devices.removeOwned(me, saved.id)).toBe(1);
    await h.devices.addDevice(mine);
    expect(await h.devices.removeByEndpoint(mine.endpoint)).toBe(1);
  });
});
