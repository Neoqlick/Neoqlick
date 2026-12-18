import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Prisma } from '../src/generated/prisma/client.js';
import { boot, type Harness } from './notification-centre-harness.js';

/**
 * The copy of the migration `notification_centre_expand` (its `copy:begin` .. `copy:end` block, the
 * real text), run against a database with real rows: every statement, in its order, twice. Each run
 * is inside a transaction that is rolled back, so the rows of the tests never reach the other specs.
 */
const migration = readFileSync(
  join(
    import.meta.dirname,
    '..',
    'prisma',
    'migrations',
    '20261218132803_notification_centre_expand',
    'migration.sql',
  ),
  'utf8',
);
const copy = migration.slice(
  migration.indexOf('-- copy:begin') + '-- copy:begin'.length,
  migration.indexOf('-- copy:end'),
);

const statements = copy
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

/** Per account: what the old structures say, and what the new ones hold. */
async function counts(tx: Prisma.TransactionClient, all: string[]) {
  const out: Record<
    string,
    {
      notifications: number;
      devices: number;
      pushOn: string[];
      offKinds: string[];
      onKinds: string[];
    }
  > = {};
  for (const userId of all) {
    const prefs = await tx.notificationPreference.findMany({
      where: { userId },
      orderBy: [{ app: 'asc' }, { kind: 'asc' }],
    });
    out[userId] = {
      notifications: await tx.notification.count({ where: { userId } }),
      devices: await tx.pushSubscription.count({ where: { userId } }),
      pushOn: (await tx.notificationAppSetting.findMany({ where: { userId, pushOn: true } }))
        .map((row) => row.app)
        .toSorted(),
      offKinds: prefs.filter((row) => !row.push).map((row) => `${row.app}:${row.kind}`),
      onKinds: prefs.filter((row) => row.push).map((row) => `${row.app}:${row.kind}`),
    };
  }
  return out;
}

const oldNotes = (prisma: Harness['prisma'], id: string) =>
  prisma.cruisingNotification.count({ where: { userId: id } });

const oldDevices = async (prisma: Harness['prisma'], id: string) =>
  (await prisma.cruisingPushSubscription.count({ where: { userId: id } })) +
  (await prisma.swipePushSubscription.count({ where: { userId: id } })) +
  (await prisma.videochatPushSubscription.count({ where: { userId: id } }));

describe('Notification centre: the migration copy (e2e)', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await boot();
    await h.forget();
  });

  afterAll(async () => {
    await h.close();
  });

  /** Runs the copy `times` times in a transaction that is rolled back, and reads `read` inside it. */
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

  /** People with every old structure filled in. */
  async function legacy() {
    const ids = {
      ana: await h.person('Ana', 'FR'),
      bob: await h.person('Bob'),
      cat: await h.person('Cat'),
      dan: await h.person('Dan'),
      eve: await h.person('Eve'),
    };
    const all = Object.values(ids);
    for (const id of all) {
      await h.prisma.cruisingProfile.create({
        data: {
          userId: id,
          birthYear: 1990,
          termsVersion: '2026-11-30.1',
          acceptedAt: new Date(),
          nickname: h.nick(id),
          // Dan turned the favourite alerts off, with a device; Eve too, with none.
          favoriteAlerts: id !== ids.dan && id !== ids.eve,
        },
      });
      await h.prisma.videochatProfile.create({
        data: {
          userId: id,
          adultConfirmedAt: new Date(),
          termsVersion: '2026-11-30.1',
          termsAcceptedAt: new Date(),
          nickname: h.nick(id),
          // Ana and Bob want the peak time alert.
          peakAlerts: id === ids.ana || id === ids.bob,
        },
      });
    }
    const conversation = await h.prisma.cruisingConversation.create({
      data: { userAId: ids.ana, userBId: ids.bob, starterId: ids.ana },
    });
    const spot = await h.prisma.cruisingSpot.create({
      data: {
        slug: `notif-migration-${randomUUID().slice(0, 8)}`,
        name: 'Migration spot',
        type: 'BEACH',
        lat: 13.1,
        lng: -148.1,
        countryCode: 'PT',
        city: 'Nowhere',
        citySlug: 'nowhere',
        description: 'A spot used to test the migration.',
        status: 'LIVE',
      },
    });
    const meetup = await h.prisma.cruisingMeetup.create({
      data: {
        spotId: spot.id,
        hostId: ids.cat,
        title: 'Meetup',
        startsAt: at('12-20T10:00'),
        endsAt: at('12-20T12:00'),
      },
    });
    const note = (
      userId: string,
      kind: 'MESSAGE' | 'WINK' | 'ALBUM_SHARED' | 'MEETUP_CANCELLED' | 'SPOT_PUBLISHED' | 'VISITS',
      data: Prisma.InputJsonValue,
      groupKey: string | null,
      createdAt: Date,
      readAt: Date | null = null,
    ) =>
      h.prisma.cruisingNotification.create({
        data: { userId, kind, data, groupKey, createdAt, readAt },
      });
    const notes = {
      // Ana is told about Bob's messages (read), Bob about Ana's.
      anaMessage: await note(
        ids.ana,
        'MESSAGE',
        { conversationId: conversation.id },
        `message:${conversation.id}`,
        at('12-01T10:00'),
        at('12-01T11:00'),
      ),
      bobMessage: await note(
        ids.bob,
        'MESSAGE',
        { conversationId: conversation.id },
        `message:${conversation.id}`,
        at('12-02T10:00'),
      ),
      album: await note(
        ids.bob,
        'ALBUM_SHARED',
        { conversationId: conversation.id },
        null,
        at('12-03T10:00'),
      ),
      winks: await note(ids.ana, 'WINK', { count: 4 }, 'wink', at('12-04T10:00')),
      visits: await note(ids.ana, 'VISITS', { count: 2 }, 'visits:2026-12-04', at('12-04T11:00')),
      cancelled: await note(
        ids.bob,
        'MEETUP_CANCELLED',
        { meetupId: meetup.id },
        null,
        at('12-05T10:00'),
      ),
      // The host is told about their own meetup: no actor.
      cancelledHost: await note(
        ids.cat,
        'MEETUP_CANCELLED',
        { meetupId: meetup.id },
        null,
        at('12-05T11:00'),
      ),
      // The conversation is gone: no actor.
      orphan: await note(
        ids.cat,
        'MESSAGE',
        { conversationId: randomUUID() },
        null,
        at('12-06T10:00'),
      ),
      // A conversation the person is not part of: no actor.
      stranger: await note(
        ids.cat,
        'MESSAGE',
        { conversationId: conversation.id },
        null,
        at('12-06T11:00'),
      ),
      // A row whose data holds something that is not an id: the copy must not fail on it.
      garbage: await note(
        ids.ana,
        'MESSAGE',
        { conversationId: 'not-an-id' },
        null,
        at('12-06T12:00'),
      ),
      // 36 characters of the right alphabet with the dashes in the wrong places.
      misplaced: await note(
        ids.ana,
        'MESSAGE',
        { conversationId: '012345-6789abcdef-0123-4567-89abcdef' },
        null,
        at('12-06T13:00'),
      ),
      published: await note(
        ids.dan,
        'SPOT_PUBLISHED',
        { spotId: spot.id },
        null,
        at('12-07T10:00'),
      ),
    };
    // Ana: a device in each app. Bob: Swipe only. Dan: Cruising and a Videochat one in an odd language.
    await h.prisma.cruisingPushSubscription.create({ data: device(ids.ana, 1) });
    await h.prisma.swipePushSubscription.create({ data: { ...device(ids.ana, 2), locale: 'es' } });
    await h.prisma.videochatPushSubscription.create({
      data: { ...device(ids.ana, 3), locale: 'en' },
    });
    await h.prisma.swipePushSubscription.create({ data: { ...device(ids.bob, 4), locale: 'en' } });
    await h.prisma.cruisingPushSubscription.create({ data: device(ids.dan, 5) });
    await h.prisma.videochatPushSubscription.create({
      data: { ...device(ids.dan, 6), locale: 'xx' },
    });
    return { ids, all, conversation, spot, meetup, notes };
  }

  it('keeps every id, read state and date, and expires an entry 30 days after it was created', async () => {
    const { all, notes } = await legacy();
    const rows = await copied(1, (tx) =>
      tx.notification.findMany({ where: { userId: { in: all } }, orderBy: { id: 'asc' } }),
    );
    const old = await h.prisma.cruisingNotification.findMany({
      where: { userId: { in: all } },
      orderBy: { id: 'asc' },
    });
    expect(rows).toHaveLength(Object.keys(notes).length);
    expect(rows.map((row) => row.id)).toEqual(old.map((row) => row.id));
    for (const [index, row] of rows.entries()) {
      const before = old[index]!;
      expect(row).toMatchObject({
        id: before.id,
        userId: before.userId,
        app: 'CRUISING',
        kind: before.kind,
        data: before.data,
        groupKey: before.groupKey,
        pushedAt: null,
      });
      expect(row.readAt?.getTime() ?? null).toBe(before.readAt?.getTime() ?? null);
      expect(row.createdAt.getTime()).toBe(before.createdAt.getTime());
      expect(row.expiresAt.getTime()).toBe(before.createdAt.getTime() + 30 * DAY);
    }
  });

  it('derives the actor where the row can say it, and leaves it null otherwise', async () => {
    const { ids, notes } = await legacy();
    const rows = await copied(1, (tx) =>
      tx.notification.findMany({ where: { id: { in: Object.values(notes).map((n) => n.id) } } }),
    );
    const actor = (id: string) => rows.find((row) => row.id === id)?.actorId;
    expect(actor(notes.anaMessage.id)).toBe(ids.bob);
    expect(actor(notes.bobMessage.id)).toBe(ids.ana);
    expect(actor(notes.album.id)).toBe(ids.ana);
    expect(actor(notes.cancelled.id)).toBe(ids.cat);
    expect(actor(notes.cancelledHost.id)).toBeNull();
    expect(actor(notes.orphan.id)).toBeNull();
    expect(actor(notes.stranger.id)).toBeNull();
    expect(actor(notes.garbage.id)).toBeNull();
    expect(actor(notes.misplaced.id)).toBeNull();
    for (const counted of [notes.winks, notes.visits, notes.published]) {
      expect(actor(counted.id)).toBeNull();
    }
  });

  it('a block reaches a migrated entry by its derived actor', async () => {
    const { ids, notes } = await legacy();
    const left = await copied(1, async (tx) => {
      await tx.notification.deleteMany({
        where: {
          OR: [
            { userId: ids.ana, actorId: ids.bob },
            { userId: ids.bob, actorId: ids.ana },
          ],
        },
      });
      return tx.notification.findMany({
        where: { id: { in: [notes.anaMessage.id, notes.bobMessage.id, notes.album.id] } },
      });
    });
    expect(left.map((row) => row.id)).toEqual([]);
  });

  it("turns the devices into devices of their app's origin with the right language", async () => {
    const { ids } = await legacy();
    const devices = await copied(1, (tx) =>
      tx.pushSubscription.findMany({
        where: { userId: { in: Object.values(ids) } },
        orderBy: { endpoint: 'asc' },
      }),
    );
    const byUser = (id: string) =>
      devices
        .filter((row) => row.userId === id)
        .map((row) => `${row.originApp}:${row.locale}`)
        .toSorted();
    // Cruising uses the account's language (Ana's is French); Swipe and Videochat their own.
    expect(byUser(ids.ana)).toEqual(['CRUISING:FR', 'SWIPE:ES', 'VIDEOCHAT:EN']);
    expect(byUser(ids.bob)).toEqual(['SWIPE:EN']);
    expect(byUser(ids.dan)).toEqual(['CRUISING:EN', 'VIDEOCHAT:EN']);
    expect(byUser(ids.cat)).toEqual([]);
  });

  it('keeps the counts of notifications, devices and effective opt-outs of every account', async () => {
    const { ids, all } = await legacy();
    const after = await copied(1, (tx) => counts(tx, all));
    for (const id of all) {
      expect(after[id]!.notifications).toBe(await oldNotes(h.prisma, id));
      expect(after[id]!.devices).toBe(await oldDevices(h.prisma, id));
    }
    // pushOn of an app is true exactly when the person has a device of that origin.
    expect(after[ids.ana]!.pushOn).toEqual(['CRUISING', 'SWIPE', 'VIDEOCHAT']);
    expect(after[ids.bob]!.pushOn).toEqual(['SWIPE']);
    expect(after[ids.dan]!.pushOn).toEqual(['CRUISING', 'VIDEOCHAT']);
    expect(after[ids.cat]!.pushOn).toEqual([]);
    // favoriteAlerts = false silences the three favourite kinds, with or without a device.
    const favourites = [
      'CRUISING:FAVORITE_ACTIVITY',
      'CRUISING:MEETUP_PLANNED',
      'CRUISING:SAFETY_ALERT',
    ];
    expect(after[ids.dan]!.offKinds).toEqual(favourites.toSorted());
    expect(after[ids.eve]!.offKinds).toEqual(favourites.toSorted());
    for (const id of [ids.ana, ids.bob, ids.cat]) expect(after[id]!.offKinds).toEqual([]);
    // peakAlerts and a video chat device still enable theirs.
    expect(after[ids.ana]!.onKinds).toEqual(['VIDEOCHAT:PEAK_TIME', 'VIDEOCHAT:WAITING']);
    expect(after[ids.bob]!.onKinds).toEqual(['VIDEOCHAT:PEAK_TIME']);
    expect(after[ids.dan]!.onKinds).toEqual(['VIDEOCHAT:WAITING']);
    expect(after[ids.cat]!.onKinds).toEqual([]);
    expect(after[ids.eve]!.onKinds).toEqual([]);
  });

  it('is safe to run again: the second run changes nothing, and the old tables are untouched', async () => {
    const { all } = await legacy();
    const read = async (tx: Prisma.TransactionClient) => ({
      notifications: await tx.notification.findMany({
        where: { userId: { in: all } },
        orderBy: { id: 'asc' },
      }),
      devices: await tx.pushSubscription.findMany({
        where: { userId: { in: all } },
        orderBy: { id: 'asc' },
      }),
      settings: await tx.notificationAppSetting.findMany({
        where: { userId: { in: all } },
        orderBy: [{ userId: 'asc' }, { app: 'asc' }],
      }),
      preferences: await tx.notificationPreference.findMany({
        where: { userId: { in: all } },
        orderBy: [{ userId: 'asc' }, { app: 'asc' }, { kind: 'asc' }],
      }),
      old: [
        await tx.cruisingNotification.count({ where: { userId: { in: all } } }),
        await tx.cruisingPushSubscription.count({ where: { userId: { in: all } } }),
        await tx.swipePushSubscription.count({ where: { userId: { in: all } } }),
        await tx.videochatPushSubscription.count({ where: { userId: { in: all } } }),
      ],
    });
    const once = await copied(1, read);
    const twice = await copied(2, read);
    expect(twice).toEqual(once);
    expect(once.notifications.length).toBeGreaterThan(0);
    expect(once.devices.length).toBeGreaterThan(0);
    expect(once.preferences.length).toBeGreaterThan(0);
    expect(await read(h.prisma as unknown as Prisma.TransactionClient)).toMatchObject({
      notifications: [],
      devices: [],
      settings: [],
      preferences: [],
      old: once.old,
    });
  });

  it('the previous release keeps working: its inserts into the old tables still succeed after the migration', async () => {
    const { ids, spot } = await legacy();
    await h.prisma.cruisingNotification.create({
      data: { userId: ids.eve, kind: 'SPOT_PUBLISHED', data: { spotId: spot.id } },
    });
    await h.prisma.cruisingPushSubscription.create({
      data: {
        userId: ids.eve,
        endpoint: `https://push.example.test/${randomUUID()}`,
        p256dh: 'p',
        auth: 'a',
      },
    });
    await h.prisma.swipePushSubscription.create({
      data: {
        userId: ids.eve,
        endpoint: `https://push.example.test/${randomUUID()}`,
        p256dh: 'p',
        auth: 'a',
        locale: 'es',
      },
    });
    await h.prisma.videochatPushSubscription.create({
      data: {
        userId: ids.eve,
        endpoint: `https://push.example.test/${randomUUID()}`,
        p256dh: 'p',
        auth: 'a',
        locale: 'en',
      },
    });
    await h.prisma.cruisingProfile.update({
      where: { userId: ids.eve },
      data: { favoriteAlerts: true },
    });
    await h.prisma.videochatProfile.update({
      where: { userId: ids.eve },
      data: { peakAlerts: true },
    });
    // Nothing of that reached the new tables: nothing writes them yet.
    expect(await h.prisma.notification.count({ where: { userId: ids.eve } })).toBe(0);
    expect(await h.prisma.pushSubscription.count({ where: { userId: ids.eve } })).toBe(0);
  });

  it('picks up what the old tables got between two runs without duplicating the rest', async () => {
    const { ids, all, spot } = await legacy();
    const after = await copied(
      2,
      async (tx) => ({
        notifications: await tx.notification.count({ where: { userId: { in: all } } }),
        devices: await tx.pushSubscription.count({ where: { userId: { in: all } } }),
      }),
      async (tx) => {
        await tx.cruisingNotification.create({
          data: { userId: ids.eve, kind: 'SPOT_PUBLISHED', data: { spotId: spot.id } },
        });
        await tx.swipePushSubscription.create({
          data: {
            userId: ids.eve,
            endpoint: `https://push.example.test/${randomUUID()}`,
            p256dh: 'p',
            auth: 'a',
            locale: 'es',
          },
        });
      },
    );
    expect(after).toEqual({ notifications: 13, devices: 7 });
  });
});
