import { randomUUID } from 'node:crypto';
import request from 'supertest';
import webpush from 'web-push';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { AuthRepository } from '../src/modules/auth/auth.repository.js';
import { AdultSafetyService } from '../src/modules/adult/adult-safety.service.js';
import { NotificationPushService } from '../src/modules/notifications/notification-push.service.js';
import { boot, type Harness } from './notification-centre-harness.js';

type Member = Awaited<ReturnType<Harness['member']>>;

const keys = webpush.generateVAPIDKeys();
const subscription = (name: string, extra: Record<string, unknown> = {}) => ({
  endpoint: `https://push.example.test/${randomUUID()}/${name}`,
  keys: { p256dh: 'p256dh-key', auth: 'auth-key' },
  locale: 'es',
  ...extra,
});

describe('Notification centre: the routes and the old aliases (e2e)', () => {
  let h: Harness;
  const server = () => h.app.getHttpServer();
  const pushed: { endpoint: string; payload: Record<string, string> }[] = [];

  beforeAll(async () => {
    process.env.VAPID_PUBLIC_KEY = keys.publicKey;
    process.env.VAPID_PRIVATE_KEY = keys.privateKey;
    h = await boot();
    await h.forget();
    vi.spyOn(h.app.get(NotificationPushService), 'send').mockImplementation((target, payload) => {
      pushed.push({ endpoint: target.endpoint, payload: JSON.parse(payload) });
      return Promise.resolve({});
    });
  });

  beforeEach(() => {
    pushed.length = 0;
  });

  afterAll(async () => {
    await h.close();
  });

  const get = (who: Member, path: string) => request(server()).get(`/v1${path}`).set(who.auth);
  const put = (who: Member, path: string, body: unknown) =>
    request(server())
      .put(`/v1${path}`)
      .set(who.auth)
      .send(body as object);
  const post = (who: Member, path: string, body: unknown = {}) =>
    request(server())
      .post(`/v1${path}`)
      .set(who.auth)
      .send(body as object);
  const check = (who: Member, app: string, endpoint: string) =>
    post(who, `/notifications/push/${app}/check`, { endpoint });
  const patch = (who: Member, path: string, body: unknown) =>
    request(server())
      .patch(`/v1${path}`)
      .set(who.auth)
      .send(body as object);
  const del = (who: Member, path: string, body?: unknown) =>
    request(server())
      .delete(`/v1${path}`)
      .set(who.auth)
      .send((body ?? {}) as object);

  const tell = (
    userId: string,
    kind: string,
    over: Partial<Parameters<Harness['service']['create']>[0]> = {},
  ) => h.service.create({ userId, app: 'CRUISING', kind, now: new Date(), ...over });

  const profileOf = (who: Member) =>
    h.prisma.cruisingProfile.findUniqueOrThrow({ where: { userId: who.id } });
  const videoOf = (who: Member) =>
    h.prisma.videochatProfile.findUniqueOrThrow({ where: { userId: who.id } });

  describe('the list and the counts', () => {
    it('needs a signed-in account', async () => {
      for (const [method, path] of [
        ['get', '/notifications'],
        ['get', '/notifications/unread'],
        ['post', '/notifications/read'],
        ['post', '/notifications/read-all'],
        ['get', '/notifications/preferences'],
        ['patch', '/notifications/preferences'],
        ['get', '/notifications/push'],
        ['put', '/notifications/push/CRUISING'],
        ['post', '/notifications/push/CRUISING/check'],
        ['delete', '/notifications/push'],
        ['delete', `/notifications/push/${randomUUID()}`],
      ] as const) {
        expect((await request(server())[method](`/v1${path}`)).status, `${method} ${path}`).toBe(
          401,
        );
      }
    });

    it('pages with a cursor, newest first, never repeating or skipping an entry', async () => {
      const me = await h.member('Pager');
      const ids: string[] = [];
      for (let i = 0; i < 5; i += 1) {
        const result = await tell(me.id, 'MEDIA_REMOVED', {
          now: new Date(Date.now() - (5 - i) * 60_000),
        });
        if (result.outcome === 'created') ids.push(result.id);
      }
      const seen: string[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 5; page += 1) {
        const res: request.Response = await get(
          me,
          `/notifications?limit=2${cursor ? `&cursor=${cursor}` : ''}`,
        ).expect(200);
        seen.push(...res.body.items.map((item: { id: string }) => item.id));
        cursor = res.body.nextCursor;
        if (!cursor) break;
      }
      expect(seen).toEqual(ids.toReversed());
      await get(me, '/notifications?cursor=nope').expect(400);
      await get(me, '/notifications?limit=0').expect(400);
      await get(me, '/notifications?limit=51').expect(400);
      await get(me, '/notifications?app=ZZ').expect(400);
    });

    it("lists only the caller's entries, with ids and counts and never a text", async () => {
      const me = await h.member('Mine');
      const other = await h.member('Other');
      await tell(me.id, 'WINK', { data: { count: 3 } });
      await tell(other.id, 'WINK', { data: { count: 1 } });
      const res = await get(me, '/notifications').expect(200);
      expect(res.body.items).toHaveLength(1);
      expect(res.body.items[0]).toMatchObject({
        app: 'CRUISING',
        kind: 'WINK',
        data: { count: 3 },
        read: false,
      });
      expect(Object.keys(res.body.items[0]).toSorted()).toEqual([
        'app',
        'createdAt',
        'data',
        'id',
        'kind',
        'read',
      ]);
    });

    it("counts the unread per app, and reads only the caller's own ids", async () => {
      const me = await h.member('Reader');
      const other = await h.member('Stranger');
      const mine = await tell(me.id, 'MEDIA_REMOVED');
      await tell(me.id, 'LOVED', { app: 'SWIPE', actorId: other.id });
      const theirs = await tell(other.id, 'MEDIA_REMOVED');
      expect((await get(me, '/notifications/unread').expect(200)).body).toEqual({
        total: 2,
        apps: { CRUISING: 1, SWIPE: 1, VIDEOCHAT: 0 },
      });
      // Someone else's id is ignored, and says nothing.
      await post(me, '/notifications/read', {
        ids: [theirs.outcome === 'created' ? theirs.id : ''],
      }).expect(204);
      expect(await h.prisma.notification.count({ where: { userId: other.id, readAt: null } })).toBe(
        1,
      );
      await post(me, '/notifications/read', { ids: ['not-an-id'] }).expect(400);
      await post(me, '/notifications/read', { ids: [] }).expect(400);
      await post(me, '/notifications/read', {
        ids: [mine.outcome === 'created' ? mine.id : ''],
      }).expect(204);
      expect((await get(me, '/notifications/unread')).body.total).toBe(1);
      // Read-all of one app leaves the others.
      await post(me, '/notifications/read-all', { app: 'CRUISING' }).expect(204);
      expect((await get(me, '/notifications/unread')).body.apps.SWIPE).toBe(1);
      await post(me, '/notifications/read-all').expect(204);
      expect((await get(me, '/notifications/unread')).body.total).toBe(0);
      expect((await get(me, '/notifications?unread=true').expect(200)).body.items).toHaveLength(0);
    });

    it('names the other person only where they may be named, never on a blocked pair', async () => {
      const me = await h.member('Named');
      const them = await h.member('Namer');
      await tell(me.id, 'MESSAGE', {
        actorId: them.id,
        data: { conversationId: randomUUID() },
      });
      const res = await get(me, '/notifications').expect(200);
      expect(res.body.items[0].actor).toEqual({ name: them.nickname });
      // A block removes the entry (and nothing is created after it).
      await h.app.get(AdultSafetyService).block(me.id, them.id, 'CRUISING');
      expect((await get(me, '/notifications')).body.items).toHaveLength(0);
      expect(
        await tell(me.id, 'MESSAGE', { actorId: them.id, data: { conversationId: randomUUID() } }),
      ).toMatchObject({ outcome: 'skipped' });
    });
  });

  describe('the preferences', () => {
    it('answers the defaults of the apps the person entered', async () => {
      const me = await h.member('Defaults');
      const res = await get(me, '/notifications/preferences').expect(200);
      expect(res.body.settings).toEqual({
        timeZone: null,
        quietEnabled: false,
        quietFrom: '23:00',
        quietTo: '08:00',
        dailyLimit: 50,
      });
      expect(res.body.apps).toEqual({
        CRUISING: { pushOn: false },
        SWIPE: { pushOn: false },
        VIDEOCHAT: { pushOn: false },
      });
      const message = res.body.kinds.find(
        (kind: { app: string; kind: string }) => kind.app === 'CRUISING' && kind.kind === 'MESSAGE',
      );
      expect(message).toMatchObject({ centre: true, push: true, mandatory: false });
    });

    it('stores only the differences from the defaults, and removes a row set back to its default', async () => {
      const me = await h.member('Differences');
      await patch(me, '/notifications/preferences', {
        kinds: [{ app: 'CRUISING', kind: 'MESSAGE', push: false }],
      }).expect(200);
      expect(await h.prisma.notificationPreference.count({ where: { userId: me.id } })).toBe(1);
      const back = await patch(me, '/notifications/preferences', {
        kinds: [{ app: 'CRUISING', kind: 'MESSAGE', push: true }],
      }).expect(200);
      expect(await h.prisma.notificationPreference.count({ where: { userId: me.id } })).toBe(0);
      expect(back.body.kinds.find((kind: { kind: string }) => kind.kind === 'MESSAGE').push).toBe(
        true,
      );
    });

    it.each([
      ['an unknown kind', { kinds: [{ app: 'CRUISING', kind: 'NOPE', push: false }] }],
      ['a kind of another app', { kinds: [{ app: 'SWIPE', kind: 'WINK', push: false }] }],
      [
        "the team's decision out of the centre",
        { kinds: [{ app: 'CRUISING', kind: 'SPOT_PUBLISHED', centre: false }] },
      ],
      ['a push for visits', { kinds: [{ app: 'CRUISING', kind: 'VISITS', push: true }] }],
      ['an app turned on', { apps: { SWIPE: { pushOn: true } } }],
      ['an unknown field', { surprise: 1 }],
      ['nothing', {}],
      ['a daily limit of 0', { settings: { dailyLimit: 0 } }],
      ['a daily limit over the maximum', { settings: { dailyLimit: 1000 } }],
      ['a time zone that does not exist', { settings: { timeZone: 'Mars/Olympus' } }],
      ['a clock that is not one', { settings: { quietFrom: '25:00' } }],
      ['quiet hours without a zone', { settings: { quietEnabled: true } }],
    ])('refuses %s with 400 and writes nothing', async (_name, body) => {
      const me = await h.member('Refused');
      await patch(me, '/notifications/preferences', body).expect(400);
      expect(await h.prisma.notificationPreference.count({ where: { userId: me.id } })).toBe(0);
      expect(await h.prisma.notificationSettings.count({ where: { userId: me.id } })).toBe(0);
    });

    it('turns quiet hours on with a zone, in the same request or already stored', async () => {
      const me = await h.member('Quiet');
      const res = await patch(me, '/notifications/preferences', {
        settings: { quietEnabled: true, timeZone: 'Europe/Madrid', dailyLimit: 20 },
      }).expect(200);
      expect(res.body.settings).toMatchObject({
        timeZone: 'Europe/Madrid',
        quietEnabled: true,
        dailyLimit: 20,
      });
      await patch(me, '/notifications/preferences', { settings: { quietFrom: '22:00' } }).expect(
        200,
      );
    });

    it('writes the old columns back: favourites and peak time', async () => {
      const me = await h.member('Columns');
      await patch(me, '/notifications/preferences', {
        kinds: [
          { app: 'CRUISING', kind: 'FAVORITE_ACTIVITY', push: false },
          { app: 'VIDEOCHAT', kind: 'PEAK_TIME', push: true },
        ],
      }).expect(200);
      // One of the two favourite kinds is off: the old switch reads true only when both are on.
      expect((await profileOf(me)).favoriteAlerts).toBe(false);
      expect((await videoOf(me)).peakAlerts).toBe(true);
      await patch(me, '/notifications/preferences', {
        kinds: [{ app: 'CRUISING', kind: 'FAVORITE_ACTIVITY', push: true }],
      }).expect(200);
      expect((await profileOf(me)).favoriteAlerts).toBe(true);
    });
  });

  describe('the devices', () => {
    it('subscribes a device of the app and writes it back to the old table', async () => {
      const me = await h.member('Device');
      const body = subscription('cruising');
      await put(me, '/notifications/push/CRUISING', body).expect(204);
      const row = await h.prisma.pushSubscription.findUniqueOrThrow({
        where: { endpoint: body.endpoint },
      });
      expect(row).toMatchObject({ userId: me.id, originApp: 'CRUISING', locale: 'ES' });
      expect(
        await h.prisma.cruisingPushSubscription.count({ where: { endpoint: body.endpoint } }),
      ).toBe(1);
      expect(
        await h.prisma.swipePushSubscription.count({ where: { endpoint: body.endpoint } }),
      ).toBe(0);
      const setting = await h.prisma.notificationAppSetting.findUniqueOrThrow({
        where: { userId_app: { userId: me.id, app: 'CRUISING' } },
      });
      expect(setting.pushOn).toBe(true);
      // The route that lists them answers the public key and never an endpoint.
      const list = await get(me, '/notifications/push').expect(200);
      expect(list.body.publicKey).toBe(keys.publicKey);
      expect(list.body.devices).toHaveLength(1);
      expect(JSON.stringify(list.body)).not.toContain('push.example.test');
      expect(list.body.devices[0]).toEqual({
        id: row.id,
        originApp: 'CRUISING',
        createdAt: row.createdAt.toISOString(),
      });
    });

    it("stores the browser's zone when it is sent, and turns on only offered default-off kinds", async () => {
      const me = await h.member('Offered');
      await put(
        me,
        '/notifications/push/VIDEOCHAT',
        subscription('v', { timeZone: 'Europe/Madrid', enableKinds: ['WAITING', 'PEAK_TIME'] }),
      ).expect(204);
      const stored = await h.prisma.notificationPreference.findMany({ where: { userId: me.id } });
      expect(stored.map((row) => `${row.kind}:${row.push}`).toSorted()).toEqual([
        'PEAK_TIME:true',
        'WAITING:true',
      ]);
      const settings = await h.prisma.notificationSettings.findUniqueOrThrow({
        where: { userId: me.id },
      });
      expect(settings.timeZone).toBe('Europe/Madrid');
      expect((await videoOf(me)).peakAlerts).toBe(true);
      // A device that comes later never resets what the person chose.
      await patch(me, '/notifications/preferences', {
        kinds: [{ app: 'VIDEOCHAT', kind: 'WAITING', push: false }],
      }).expect(200);
      await put(me, '/notifications/push/VIDEOCHAT', subscription('v2')).expect(204);
      // Off is the default of this kind, so no row says it, and the new device did not turn it on.
      expect(
        await h.prisma.notificationPreference.count({
          where: { userId: me.id, app: 'VIDEOCHAT', kind: 'WAITING' },
        }),
      ).toBe(0);
    });

    it.each([
      ['a kind that is on by default', { enableKinds: ['MESSAGE'] }],
      ['a kind that never pushes', { enableKinds: ['VISITS'] }],
      ['a kind of another app', { enableKinds: ['WAITING'] }],
      ['a zone that does not exist', { timeZone: 'Nowhere/Land' }],
      ['an endpoint that is not https', { endpoint: 'http://push.example.test/x' }],
      ['a language we do not speak', { locale: 'xx' }],
    ])('refuses %s with 400 and stores nothing', async (_name, extra) => {
      const me = await h.member('Bad');
      await put(me, '/notifications/push/CRUISING', subscription('bad', extra)).expect(400);
      expect(await h.prisma.pushSubscription.count({ where: { userId: me.id } })).toBe(0);
      expect(await h.prisma.cruisingPushSubscription.count({ where: { userId: me.id } })).toBe(0);
    });

    it('answers 409 when the rules of the app are old, and 400 for an app that does not exist', async () => {
      const me = await h.member('Old');
      await h.prisma.swipeProfile.update({
        where: { userId: me.id },
        data: { termsVersion: 'old' },
      });
      await put(me, '/notifications/push/SWIPE', subscription('s')).expect(409);
      await put(me, '/notifications/push/NOPE', subscription('s')).expect(400);
      expect(await h.prisma.pushSubscription.count({ where: { userId: me.id } })).toBe(0);
    });

    it('keeps at most 10 devices a person and the old table to its own limit', async () => {
      const me = await h.member('Ten');
      for (let i = 0; i < 12; i += 1) {
        await put(me, '/notifications/push/CRUISING', subscription(`c${i}`)).expect(204);
      }
      expect(await h.prisma.pushSubscription.count({ where: { userId: me.id } })).toBe(10);
      expect(await h.prisma.cruisingPushSubscription.count({ where: { userId: me.id } })).toBe(5);
    });

    it('removes a device by endpoint (an unknown one is fine) and by id only for its owner', async () => {
      const me = await h.member('Removing');
      const other = await h.member('NotMine');
      const first = subscription('a');
      const second = subscription('b');
      await put(me, '/notifications/push/SWIPE', first).expect(204);
      await put(me, '/notifications/push/VIDEOCHAT', second).expect(204);
      await del(other, '/notifications/push', { endpoint: first.endpoint }).expect(204);
      expect(await h.prisma.pushSubscription.count({ where: { userId: me.id } })).toBe(2);
      await del(me, '/notifications/push', { endpoint: first.endpoint }).expect(204);
      await del(me, '/notifications/push', {
        endpoint: 'https://push.example.test/unknown',
      }).expect(204);
      // Gone from the new table and from the old one.
      expect(
        await h.prisma.swipePushSubscription.count({ where: { endpoint: first.endpoint } }),
      ).toBe(0);
      const remaining = await h.prisma.pushSubscription.findFirstOrThrow({
        where: { userId: me.id },
      });
      await del(other, `/notifications/push/${remaining.id}`).expect(204);
      expect(await h.prisma.pushSubscription.count({ where: { userId: me.id } })).toBe(1);
      await del(me, `/notifications/push/${remaining.id}`).expect(204);
      expect(await h.prisma.pushSubscription.count({ where: { userId: me.id } })).toBe(0);
      expect(
        await h.prisma.videochatPushSubscription.count({ where: { endpoint: second.endpoint } }),
      ).toBe(0);
      await del(me, '/notifications/push/not-an-id').expect(400);
    });

    it('checks a device: true only for the own row of that app', async () => {
      const me = await h.member('Check');
      const other = await h.member('CheckOther');
      const mine = subscription('mine');
      const theirs = subscription('theirs');
      await put(me, '/notifications/push/SWIPE', mine).expect(204);
      await put(other, '/notifications/push/SWIPE', theirs).expect(204);
      const own = await check(me, 'SWIPE', mine.endpoint).expect(200);
      expect(own.body).toEqual({ stored: true });
      // Another app, another account, and an endpoint nobody stored: the same answer.
      for (const [who, app, endpoint] of [
        [me, 'CRUISING', mine.endpoint],
        [me, 'SWIPE', theirs.endpoint],
        [other, 'SWIPE', mine.endpoint],
        [me, 'SWIPE', 'https://push.example.test/never-stored'],
      ] as const) {
        const res = await check(who, app, endpoint).expect(200);
        expect(res.body, `${app} ${endpoint}`).toEqual({ stored: false });
      }
      // A shared browser: the endpoint moves to the last account, and the first one loses it.
      await put(other, '/notifications/push/SWIPE', mine).expect(204);
      expect((await check(me, 'SWIPE', mine.endpoint)).body).toEqual({ stored: false });
      expect((await check(other, 'SWIPE', mine.endpoint)).body).toEqual({ stored: true });
      await del(other, '/notifications/push', { endpoint: mine.endpoint }).expect(204);
      expect((await check(other, 'SWIPE', mine.endpoint)).body).toEqual({ stored: false });
    });

    it('rejects a bad check body or app, and stores nothing', async () => {
      const me = await h.member('CheckBad');
      const path = '/notifications/push/CRUISING/check';
      for (const body of [
        {},
        { endpoint: 'http://push.example.test/x' },
        { endpoint: 'not a url' },
        { endpoint: `https://push.example.test/${'a'.repeat(2_000)}` },
      ]) {
        const res = await post(me, path, body);
        expect(res.status).toBe(400);
        expect(JSON.stringify(res.body)).not.toContain('push.example.test');
      }
      expect((await check(me, 'NOPE', 'https://push.example.test/x')).status).toBe(400);
      await request(server())
        .post(`/v1${path}`)
        .send({ endpoint: 'https://push.example.test/x' })
        .expect(401);
      expect(await h.prisma.pushSubscription.count({ where: { userId: me.id } })).toBe(0);
    });

    it('switching an app off deletes its devices only, here and in the old tables', async () => {
      const me = await h.member('Off');
      await put(me, '/notifications/push/CRUISING', subscription('c')).expect(204);
      await put(me, '/notifications/push/SWIPE', subscription('s')).expect(204);
      await patch(me, '/notifications/preferences', {
        apps: { CRUISING: { pushOn: false } },
      }).expect(200);
      const left = await h.prisma.pushSubscription.findMany({ where: { userId: me.id } });
      expect(left.map((row) => row.originApp)).toEqual(['SWIPE']);
      expect(await h.prisma.cruisingPushSubscription.count({ where: { userId: me.id } })).toBe(0);
      expect(await h.prisma.swipePushSubscription.count({ where: { userId: me.id } })).toBe(1);
    });
  });

  describe('the old routes', () => {
    it("Cruising: the device goes to the shared table with the account's language, and the list keeps its old shape", async () => {
      const me = await h.member('OldCruising', 'FR');
      const body = subscription('c');
      await put(me, '/cruising/push', { endpoint: body.endpoint, keys: body.keys }).expect(204);
      const row = await h.prisma.pushSubscription.findUniqueOrThrow({
        where: { endpoint: body.endpoint },
      });
      expect(row).toMatchObject({ originApp: 'CRUISING', locale: 'FR' });
      expect(
        await h.prisma.cruisingPushSubscription.count({ where: { endpoint: body.endpoint } }),
      ).toBe(1);
      await tell(me.id, 'WINK', { data: { count: 2 } });
      const old = await get(me, '/cruising/notifications').expect(200);
      expect(old.body.items[0]).toMatchObject({ kind: 'WINK', data: { count: 2 }, read: false });
      expect(old.body.unread).toBe(1);
      await del(me, '/cruising/push', { endpoint: body.endpoint }).expect(204);
      expect(await h.prisma.pushSubscription.count({ where: { userId: me.id } })).toBe(0);
      expect(await h.prisma.cruisingPushSubscription.count({ where: { userId: me.id } })).toBe(0);
    });

    it('Cruising: the favourites switch of the profile is the three favourite kinds', async () => {
      const me = await h.member('OldFavourites');
      await patch(me, '/cruising/profile', { favoriteAlerts: false }).expect(200);
      const rows = await h.prisma.notificationPreference.findMany({
        where: { userId: me.id },
        orderBy: { kind: 'asc' },
      });
      expect(rows.map((row) => `${row.kind}:${row.centre}:${row.push}`)).toEqual([
        'FAVORITE_ACTIVITY:true:false',
        'MEETUP_PLANNED:true:false',
        'SAFETY_ALERT:true:false',
      ]);
      expect((await profileOf(me)).favoriteAlerts).toBe(false);
      await patch(me, '/cruising/profile', { favoriteAlerts: true }).expect(200);
      expect(await h.prisma.notificationPreference.count({ where: { userId: me.id } })).toBe(0);
    });

    it("Swipe: the device is Swipe's, in English or Spanish, and the old table has it", async () => {
      const me = await h.member('OldSwipe');
      const body = subscription('sw', { locale: 'en' });
      await put(me, '/swipe/push', {
        endpoint: body.endpoint,
        keys: body.keys,
        locale: 'en',
      }).expect(204);
      const row = await h.prisma.pushSubscription.findUniqueOrThrow({
        where: { endpoint: body.endpoint },
      });
      expect(row).toMatchObject({ originApp: 'SWIPE', locale: 'EN' });
      const old = await h.prisma.swipePushSubscription.findUniqueOrThrow({
        where: { endpoint: body.endpoint },
      });
      expect(old.locale).toBe('en');
      await del(me, '/swipe/push', { endpoint: body.endpoint }).expect(204);
      expect(await h.prisma.swipePushSubscription.count({ where: { userId: me.id } })).toBe(0);
    });

    it('Videochat: the device also means "someone is waiting", and the peak switch is its kind', async () => {
      const me = await h.member('OldVideo');
      const body = subscription('vc', { locale: 'es' });
      await put(me, '/videochat/push', {
        endpoint: body.endpoint,
        keys: body.keys,
        locale: 'es',
      }).expect(204);
      const waiting = await h.prisma.notificationPreference.findUniqueOrThrow({
        where: { userId_app_kind: { userId: me.id, app: 'VIDEOCHAT', kind: 'WAITING' } },
      });
      expect(waiting.push).toBe(true);
      expect(
        await h.prisma.videochatPushSubscription.count({ where: { endpoint: body.endpoint } }),
      ).toBe(1);
      const peak = await put(me, '/videochat/push/peak', { on: true }).expect(200);
      expect(peak.body).toEqual({ on: true });
      const kind = await h.prisma.notificationPreference.findUniqueOrThrow({
        where: { userId_app_kind: { userId: me.id, app: 'VIDEOCHAT', kind: 'PEAK_TIME' } },
      });
      expect(kind.push).toBe(true);
      expect((await videoOf(me)).peakAlerts).toBe(true);
      await put(me, '/videochat/push/peak', { on: false }).expect(200);
      expect((await videoOf(me)).peakAlerts).toBe(false);
    });
  });

  describe('what ends a device', () => {
    it('an old-table row with no counterpart is swept by a push switch (its app only) and by a sign-out', async () => {
      const me = await h.member('Orphans');
      const orphan = (n: number) => ({
        userId: me.id,
        endpoint: `https://push.example.test/${randomUUID()}/orphan${n}`,
        p256dh: 'p',
        auth: 'a',
      });
      await h.prisma.cruisingPushSubscription.create({ data: orphan(1) });
      await h.prisma.swipePushSubscription.create({ data: { ...orphan(2), locale: 'en' } });
      await h.prisma.videochatPushSubscription.create({ data: { ...orphan(3), locale: 'en' } });
      await patch(me, '/notifications/preferences', {
        apps: { CRUISING: { pushOn: false } },
      }).expect(200);
      expect(await h.prisma.cruisingPushSubscription.count({ where: { userId: me.id } })).toBe(0);
      expect(await h.prisma.swipePushSubscription.count({ where: { userId: me.id } })).toBe(1);
      expect(await h.prisma.videochatPushSubscription.count({ where: { userId: me.id } })).toBe(1);
      await post(me, '/auth/sessions/revoke-all').expect(204);
      expect(await h.prisma.swipePushSubscription.count({ where: { userId: me.id } })).toBe(0);
      expect(await h.prisma.videochatPushSubscription.count({ where: { userId: me.id } })).toBe(0);
    });

    it('signing out everywhere deletes the devices here and in the old tables', async () => {
      const me = await h.member('SignOut');
      await put(me, '/notifications/push/CRUISING', subscription('a')).expect(204);
      await put(me, '/notifications/push/SWIPE', subscription('b')).expect(204);
      await post(me, '/auth/sessions/revoke-all').expect(204);
      expect(await h.prisma.pushSubscription.count({ where: { userId: me.id } })).toBe(0);
      expect(await h.prisma.cruisingPushSubscription.count({ where: { userId: me.id } })).toBe(0);
      expect(await h.prisma.swipePushSubscription.count({ where: { userId: me.id } })).toBe(0);
    });

    it('a new password and a password reset delete the devices, in the old tables too', async () => {
      const auth = h.app.get(AuthRepository);
      for (const how of ['change', 'reset'] as const) {
        const me = await h.member(`Password${how}`);
        await put(me, '/notifications/push/CRUISING', subscription('a')).expect(204);
        await put(me, '/notifications/push/VIDEOCHAT', subscription('b')).expect(204);
        expect(await h.prisma.pushSubscription.count({ where: { userId: me.id } })).toBe(2);
        if (how === 'change') {
          await auth.changePassword(me.id, 'new-hash', 'no-such-token');
        } else {
          const token = randomUUID();
          await h.prisma.passwordResetToken.create({
            data: {
              userId: me.id,
              tokenHash: createHash('sha256').update(token).digest('hex'),
              expiresAt: new Date(Date.now() + 3_600_000),
            },
          });
          const spent = await auth.resetPassword(
            createHash('sha256').update(token).digest('hex'),
            async () => 'new-hash',
          );
          if (!spent) throw new Error('the reset token was not spent');
        }
        expect(await h.prisma.pushSubscription.count({ where: { userId: me.id } })).toBe(0);
        expect(await h.prisma.cruisingPushSubscription.count({ where: { userId: me.id } })).toBe(0);
        expect(await h.prisma.videochatPushSubscription.count({ where: { userId: me.id } })).toBe(
          0,
        );
      }
    });

    it('deleting the account deletes the entries about the person and from them, and the devices', async () => {
      const me = await h.member('Gone');
      const them = await h.member('Stays');
      await put(me, '/notifications/push/CRUISING', subscription('g')).expect(204);
      await tell(me.id, 'MEDIA_REMOVED');
      await tell(them.id, 'MESSAGE', { actorId: me.id, data: { conversationId: randomUUID() } });
      await h.prisma.notificationSettings.create({
        data: { userId: me.id, timeZone: 'Europe/Madrid' },
      });
      await h.prisma.user.delete({ where: { id: me.id } });
      const entries = await h.prisma.notification.count({
        where: { OR: [{ userId: me.id }, { actorId: me.id }] },
      });
      expect(entries).toBe(0);
      expect(await h.prisma.pushSubscription.count({ where: { userId: me.id } })).toBe(0);
      expect(await h.prisma.cruisingPushSubscription.count({ where: { userId: me.id } })).toBe(0);
      expect(await h.prisma.notificationSettings.count({ where: { userId: me.id } })).toBe(0);
      expect(await h.prisma.notification.count({ where: { userId: them.id } })).toBe(0);
    });
  });

  describe('the data export', () => {
    it('lists the entries, settings, choices, switches and devices, and never an endpoint or a key', async () => {
      const me = await h.member('Export');
      const body = subscription('x');
      await put(me, '/notifications/push/SWIPE', { ...body, timeZone: 'Europe/Madrid' }).expect(
        204,
      );
      await patch(me, '/notifications/preferences', {
        kinds: [{ app: 'SWIPE', kind: 'MESSAGE', push: false }],
      }).expect(200);
      await tell(me.id, 'MEDIA_REMOVED');
      const exported = (await get(me, '/auth/me/export').expect(200)).body;
      expect(exported.notificationCentre.notifications).toEqual([
        expect.objectContaining({ app: 'CRUISING', kind: 'MEDIA_REMOVED', readAt: null }),
      ]);
      expect(exported.notificationCentre.settings).toMatchObject({ timeZone: 'Europe/Madrid' });
      expect(exported.notificationCentre.preferences).toEqual([
        { app: 'SWIPE', kind: 'MESSAGE', centre: true, push: false },
      ]);
      expect(exported.notificationCentre.apps).toEqual([{ app: 'SWIPE', pushOn: true }]);
      expect(exported.notificationCentre.devices).toHaveLength(1);
      const text = JSON.stringify(exported);
      expect(text).not.toContain('push.example.test');
      expect(text).not.toContain('p256dh-key');
      expect(text).not.toContain('auth-key');
    });
  });

  describe('a push, from the producer to the device of its own host', () => {
    it('reaches only the devices of the app the entry belongs to, with the discreet text', async () => {
      const me = await h.member('Host', 'ES');
      const other = await h.member('Sender');
      const c = subscription('c');
      const s = subscription('s');
      await put(me, '/notifications/push/CRUISING', c).expect(204);
      await put(me, '/notifications/push/SWIPE', s).expect(204);
      const push = h.app.get(NotificationPushService);
      await push.notify({
        userId: me.id,
        app: 'SWIPE',
        kind: 'MATCH',
        actorId: other.id,
        data: { matchId: randomUUID() },
        now: new Date(),
      });
      expect(pushed.map((item) => item.endpoint)).toEqual([s.endpoint]);
      expect(pushed[0]!.payload).toMatchObject({ title: 'Neoqlick', body: 'Tienes una novedad.' });
      expect(Object.keys(pushed[0]!.payload).toSorted()).toEqual(['body', 'tag', 'title', 'url']);
      // An app with no device of its own gets nothing, whatever other devices the person has.
      pushed.length = 0;
      await push.notify({
        userId: me.id,
        app: 'VIDEOCHAT',
        kind: 'INCOMING_CALL',
        actorId: other.id,
        now: new Date(),
      });
      expect(pushed).toEqual([]);
    });

    it('holds a push at the daily limit, while a safety alert passes whatever the day holds', async () => {
      const me = await h.member('Limited');
      await put(me, '/notifications/push/CRUISING', subscription('c')).expect(204);
      await patch(me, '/notifications/preferences', { settings: { dailyLimit: 5 } }).expect(200);
      const push = h.app.get(NotificationPushService);
      const favourite = () =>
        push.notify({
          userId: me.id,
          app: 'CRUISING',
          kind: 'FAVORITE_ACTIVITY',
          data: { spotId: randomUUID() },
          now: new Date(),
        });
      for (let i = 0; i < 7; i += 1) await favourite();
      expect(pushed).toHaveLength(5);
      await push.notify({
        userId: me.id,
        app: 'CRUISING',
        kind: 'SAFETY_ALERT',
        data: { spotId: randomUUID() },
        now: new Date(),
      });
      expect(pushed).toHaveLength(6);
    });
  });
});
