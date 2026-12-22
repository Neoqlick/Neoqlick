import { randomUUID } from 'node:crypto';
import request from 'supertest';
import webpush from 'web-push';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdultApp } from '../src/generated/prisma/enums.js';
import { AdultSafetyService } from '../src/modules/adult/adult-safety.service.js';
import { CruisingPushService } from '../src/modules/cruising/cruising-push.service.js';
import { hasCruisingPush, pushStateSelect } from '../src/modules/cruising/cruising-push-state.js';
import { NotificationPushService } from '../src/modules/notifications/notification-push.service.js';
import { VideochatRepository } from '../src/modules/videochat/videochat.repository.js';
import { VIDEOCHAT_TERMS_VERSION } from '../src/modules/videochat/videochat.schemas.js';
import { boot, type Harness } from './notification-centre-harness.js';

type Member = Awaited<ReturnType<Harness['member']>>;

const APPS = ['CRUISING', 'SWIPE', 'VIDEOCHAT'] as const;
const keys = webpush.generateVAPIDKeys();
/** What a browser sends: `name` tells one device from another in the assertions. */
const subscription = (name: string, extra: Record<string, unknown> = {}) => ({
  endpoint: `https://push.example.test/${randomUUID()}/${name}`,
  keys: { p256dh: 'p256dh-key', auth: 'auth-key' },
  locale: 'es',
  ...extra,
});

/** An hour of the day as the settings take it. */
const hh = (value: number) => `${String((value + 24) % 24).padStart(2, '0')}:00`;

describe('Push devices of the app host (e2e)', () => {
  let h: Harness;
  let push: NotificationPushService;
  let sent: { device: string; url: string }[] = [];

  beforeAll(async () => {
    process.env.VAPID_PUBLIC_KEY = keys.publicKey;
    process.env.VAPID_PRIVATE_KEY = keys.privateKey;
    h = await boot();
    await h.forget();
    push = h.app.get(NotificationPushService);
    vi.spyOn(push, 'send').mockImplementation((target, payload) => {
      sent.push({
        device: target.endpoint.split('/').at(-1)!,
        url: (JSON.parse(payload) as { url: string }).url,
      });
      return Promise.resolve({});
    });
  });

  beforeEach(() => {
    sent = [];
  });

  afterAll(async () => {
    await h.close();
  });

  const call = (
    who: Member,
    method: 'get' | 'put' | 'post' | 'patch' | 'delete',
    path: string,
    body?: object,
  ) => {
    const req = request(h.app.getHttpServer())[method](`/v1${path}`).set(who.auth);
    return body ? req.send(body) : req;
  };
  /** Turning an app's switch on from the app host, or from the app's own host. */
  const on = (who: Member, app: AdultApp, body: object) =>
    call(who, 'put', `/notifications/push/${app}`, body).expect(204);
  const off = (who: Member, app: AdultApp) =>
    call(who, 'patch', '/notifications/preferences', { apps: { [app]: { pushOn: false } } }).expect(
      200,
    );
  const stored = async (who: Member, app: AdultApp, endpoint: string, appHost?: boolean) =>
    (
      (await call(who, 'post', `/notifications/push/${app}/check`, {
        endpoint,
        ...(appHost === undefined ? {} : { appHost }),
      }).expect(200)) as { body: { stored: boolean } }
    ).body.stored;
  const rows = (who: Member) =>
    h.prisma.pushSubscription.findMany({
      where: { userId: who.id },
      orderBy: { createdAt: 'asc' },
    });
  const inOldTables = async (who: Member) => {
    const where = { userId: who.id };
    return (
      (await h.prisma.cruisingPushSubscription.count({ where })) +
      (await h.prisma.swipePushSubscription.count({ where })) +
      (await h.prisma.videochatPushSubscription.count({ where }))
    );
  };
  /** One event of each app; who receives it, by device name, and the page it opens. */
  const told = async (who: Member, app: AdultApp) => {
    sent = [];
    if (app === 'SWIPE') {
      const from = await h.member('Sender');
      await push.notify({
        userId: who.id,
        app,
        kind: 'MATCH',
        actorId: from.id,
        data: { matchId: randomUUID() },
      });
    } else {
      const kind = app === 'CRUISING' ? 'MEDIA_REMOVED' : 'WAITING';
      await push.notify({ userId: who.id, app, kind, data: {} });
    }
    return sent.map((one) => `${one.device} ${one.url}`).toSorted();
  };

  /** Something a person of their own does to `who` in Swipe. */
  const fromSomeone = async (who: Member) => {
    const from = await h.member('Someone');
    return { userId: who.id, app: 'SWIPE' as const, actorId: from.id };
  };

  it('is one device for two apps, each with its own switch, and opens the page of its host', async () => {
    const me = await h.member('Shared');
    const body = subscription('shared', { appHost: true });
    await on(me, 'SWIPE', body);
    await on(me, 'CRUISING', body);
    const [row, ...more] = await rows(me);
    expect(more).toEqual([]);
    // The second app reuses the row and changes neither of the two.
    expect(row).toMatchObject({ originApp: 'SWIPE', appHost: true });
    expect(await inOldTables(me)).toBe(0);
    expect(await told(me, 'SWIPE')).toEqual(['shared /es/swipe/matches']);
    expect(await told(me, 'CRUISING')).toEqual(['shared /es/cruising/notifications']);
    // Videochat's switch was never turned on: the device is there and it stays silent.
    expect(await told(me, 'VIDEOCHAT')).toEqual([]);
    for (const app of APPS) expect(await stored(me, app, body.endpoint, true)).toBe(true);
  });

  it('switching one app off keeps the device and stops only that app', async () => {
    const me = await h.member('OneOff');
    const body = subscription('shared', { appHost: true });
    await on(me, 'SWIPE', body);
    await on(me, 'CRUISING', body);
    // The app that made the device is the one switched off: the hard case.
    await off(me, 'SWIPE');
    expect(await rows(me)).toHaveLength(1);
    expect(await told(me, 'SWIPE')).toEqual([]);
    expect(await told(me, 'CRUISING')).toEqual(['shared /es/cruising/notifications']);
    // On again finds the same device.
    await on(me, 'SWIPE', body);
    expect(await rows(me)).toHaveLength(1);
    expect(await told(me, 'SWIPE')).toEqual(['shared /es/swipe/matches']);
  });

  it('an older device of the same app still receives, at its own short address, and only its app', async () => {
    const me = await h.member('Older');
    await on(me, 'SWIPE', subscription('older'));
    await on(me, 'SWIPE', subscription('shared', { appHost: true }));
    await on(me, 'CRUISING', subscription('older-map'));
    expect(await told(me, 'SWIPE')).toEqual(['older /es/matches', 'shared /es/swipe/matches']);
    expect(await told(me, 'CRUISING')).toEqual([
      'older-map /es/notifications',
      'shared /es/cruising/notifications',
    ]);
    // Off removes the older device of that app, and nobody else's.
    await off(me, 'SWIPE');
    expect((await rows(me)).map((row) => `${row.originApp} ${row.appHost}`)).toEqual([
      'SWIPE true',
      'CRUISING false',
    ]);
    // The offer to remove an older one goes by id.
    const list = await call(me, 'get', '/notifications/push?appHost=true').expect(200);
    const older = (list.body.devices as { id: string; appHost: boolean }[]).filter(
      (device) => !device.appHost,
    );
    expect(older).toHaveLength(1);
    await call(me, 'delete', `/notifications/push/${older[0]!.id}`).expect(204);
    expect((await rows(me)).map((row) => row.appHost)).toEqual([true]);
  });

  it('counts for the rules of the producers: Cruising alerts, waiting and peak time', async () => {
    const me = await h.member('Producers');
    const body = subscription('shared', { appHost: true });
    const state = () =>
      h.prisma.user.findUniqueOrThrow({ where: { id: me.id }, select: pushStateSelect });
    await on(me, 'SWIPE', body);
    // The device is there, but Cruising's switch is not on.
    expect(hasCruisingPush(await state())).toBe(false);
    expect(await h.app.get(CruisingPushService).hasDevice(me.id)).toBe(false);
    await on(me, 'CRUISING', body);
    expect(hasCruisingPush(await state())).toBe(true);
    expect(await h.app.get(CruisingPushService).hasDevice(me.id)).toBe(true);
    // A push with no entry in the centre (the safety timer) goes to it too, on its own address.
    await push.direct(me.id, 'CRUISING', { urgent: true, ttl: 600, path: '/me/safety' });
    expect(sent).toEqual([{ device: 'shared', url: '/es/cruising/me/safety' }]);

    const now = new Date();
    const query = {
      termsVersion: VIDEOCHAT_TERMS_VERSION,
      notifiedBefore: now,
      now,
      excludeUserIds: [],
      take: 500,
    };
    const videochat = h.app.get(VideochatRepository);
    const mine = (found: { userId: string }[]) => found.filter((row) => row.userId === me.id);
    expect(mine(await videochat.pushCandidates(query))).toEqual([]);
    await on(me, 'VIDEOCHAT', { ...body, enableKinds: ['WAITING', 'PEAK_TIME'] });
    expect(mine(await videochat.pushCandidates(query))).toHaveLength(1);
    expect(mine(await videochat.peakCandidates(query))).toHaveLength(1);
  });

  it('keeps to 10 devices, the shared one among them, whichever apps use it', async () => {
    const me = await h.member('Limit');
    const body = subscription('shared', { appHost: true });
    for (let i = 0; i < 9; i += 1) await on(me, 'CRUISING', subscription(`c${i}`));
    for (const app of APPS) await on(me, app, body);
    expect(await rows(me)).toHaveLength(10);
    await on(me, 'CRUISING', subscription('c9'));
    const left = await rows(me);
    expect(left).toHaveLength(10);
    // The oldest went, not the shared one.
    expect(left.some((row) => row.appHost)).toBe(true);
    expect(left.some((row) => row.endpoint.endsWith('/c0'))).toBe(false);
  });

  it('is forgotten on sign-out, by its endpoint or with every session, for the three apps', async () => {
    const me = await h.member('SignOutShared');
    const body = subscription('shared', { appHost: true });
    for (const how of ['endpoint', 'everywhere'] as const) {
      for (const app of APPS) await on(me, app, body);
      if (how === 'endpoint') {
        await call(me, 'delete', '/notifications/push', { endpoint: body.endpoint }).expect(204);
      } else {
        await call(me, 'post', '/auth/sessions/revoke-all').expect(204);
      }
      expect(await rows(me)).toEqual([]);
      for (const app of APPS) expect(await told(me, app)).toEqual([]);
    }
  });

  it('a block silences the other person on the shared device, in every app', async () => {
    const me = await h.member('Blocker');
    const them = await h.member('Blocked');
    const body = subscription('shared', { appHost: true });
    await on(me, 'SWIPE', body);
    const match = { userId: me.id, app: 'SWIPE' as const, kind: 'MATCH', actorId: them.id };
    await push.notify({ ...match, data: { matchId: randomUUID() } });
    expect(sent).toHaveLength(1);
    sent = [];
    await h.app.get(AdultSafetyService).block(me.id, them.id, 'CRUISING');
    await push.notify({ ...match, data: { matchId: randomUUID() } });
    expect(sent).toEqual([]);
  });

  it('on a shared browser the next account gets a device of its own', async () => {
    const first = await h.member('First');
    const next = await h.member('Next');
    const body = subscription('shared', { appHost: true });
    await on(first, 'CRUISING', body);
    await on(next, 'SWIPE', body);
    expect(await rows(first)).toEqual([]);
    // Nothing of the first account is left in it, not even the app it had turned on.
    expect((await rows(next)).map((row) => row.originApp)).toEqual(['SWIPE']);
    expect(await stored(first, 'CRUISING', body.endpoint, true)).toBe(false);
  });

  it('a browser that changed account lets the last one go, and never takes one’s own', async () => {
    const first = await h.member('LeftOn');
    const next = await h.member('NextHere');
    const body = subscription('shared', { appHost: true });
    const release = async (who: Member, endpoint = body.endpoint) =>
      (await call(who, 'post', '/notifications/push/release', { endpoint }).expect(200)).body;
    await on(first, 'SWIPE', body);
    const elsewhere = subscription('phone');
    await on(first, 'SWIPE', elsewhere);
    // Its own person is told no, whatever app they ask from, and keeps it.
    expect(await release(first)).toEqual({ released: false });
    expect(await rows(first)).toHaveLength(2);
    expect(await release(next)).toEqual({ released: true });
    // Only that browser stops: the first person's other device goes on.
    expect(await told(first, 'SWIPE')).toEqual(['phone /es/matches']);
    // An endpoint nobody stored answers the same.
    expect(await release(next)).toEqual({ released: true });
    // Once it is the second person's, the first one's visit does not find it theirs either.
    await on(next, 'CRUISING', body);
    expect(await release(next)).toEqual({ released: false });
    expect(await told(next, 'CRUISING')).toEqual(['shared /es/cruising/notifications']);
    await call(next, 'post', '/notifications/push/release', { endpoint: 'x' }).expect(400);
  });

  describe('the person’s limits hold on the shared device', () => {
    it('quiet hours: nothing but what is urgent', async () => {
      const me = await h.member('Quiet');
      const body = subscription('shared', { appHost: true, timeZone: 'UTC' });
      await on(me, 'SWIPE', body);
      await on(me, 'CRUISING', body);
      const hour = new Date().getUTCHours();
      await call(me, 'patch', '/notifications/preferences', {
        settings: { quietEnabled: true, quietFrom: hh(hour - 1), quietTo: hh(hour + 2) },
      }).expect(200);
      expect(await told(me, 'SWIPE')).toEqual([]);
      expect(await told(me, 'CRUISING')).toEqual([]);
      const tieId = randomUUID();
      await push.notify({
        ...(await fromSomeone(me)),
        kind: 'INCOMING_CALL',
        data: { callId: randomUUID(), tieId },
      });
      expect(sent).toEqual([{ device: 'shared', url: `/es/swipe/matches/${tieId}/call` }]);
      await call(me, 'patch', '/notifications/preferences', {
        settings: { quietEnabled: false },
      }).expect(200);
      expect(await told(me, 'SWIPE')).toEqual(['shared /es/swipe/matches']);
    });

    it('the daily limit is one for the apps together, and messages pass it', async () => {
      const me = await h.member('Daily');
      const body = subscription('shared', { appHost: true });
      await on(me, 'SWIPE', body);
      await on(me, 'CRUISING', body);
      await call(me, 'patch', '/notifications/preferences', {
        settings: { dailyLimit: 5 },
      }).expect(200);
      for (let i = 0; i < 4; i += 1) expect(await told(me, 'SWIPE')).toHaveLength(1);
      const wink = { userId: me.id, app: 'CRUISING' as const, kind: 'WINK', data: { count: 1 } };
      sent = [];
      await push.notify(wink);
      expect(sent).toHaveLength(1);
      // Five: no more of either app today.
      expect(await told(me, 'SWIPE')).toEqual([]);
      await push.notify(wink);
      expect(sent).toEqual([]);
      await push.notify({
        ...(await fromSomeone(me)),
        kind: 'MESSAGE',
        data: { matchId: randomUUID() },
      });
      expect(sent).toHaveLength(1);
    });
  });

  it('a push service that no longer knows the shared device removes it once, for every app', async () => {
    const me = await h.member('Gone');
    const body = subscription('shared', { appHost: true });
    for (const app of APPS) await on(me, app, body);
    vi.mocked(push.send).mockRejectedValueOnce(
      Object.assign(new Error('gone'), { statusCode: 410 }),
    );
    await told(me, 'CRUISING');
    expect(await rows(me)).toEqual([]);
    // The switches stay as they were: the website offers the device again, and only on a press.
    const { body: preferences } = await call(me, 'get', '/notifications/preferences').expect(200);
    for (const app of APPS) expect(preferences.apps[app].pushOn).toBe(true);
  });

  describe('the website that does not know the app host', () => {
    it('gets the answers it got before', async () => {
      const me = await h.member('OldSite');
      const own = subscription('own');
      await on(me, 'SWIPE', own);
      const [row] = await rows(me);
      expect(row).toMatchObject({ originApp: 'SWIPE', appHost: false });
      const list = await call(me, 'get', '/notifications/push').expect(200);
      expect(list.body).toEqual({
        publicKey: keys.publicKey,
        devices: [{ id: row!.id, originApp: 'SWIPE', createdAt: row!.createdAt.toISOString() }],
      });
      expect(await stored(me, 'SWIPE', own.endpoint)).toBe(true);
      expect(await stored(me, 'CRUISING', own.endpoint)).toBe(false);
      expect(await inOldTables(me)).toBe(1);
      expect(await told(me, 'SWIPE')).toEqual(['own /es/matches']);
      expect(await told(me, 'CRUISING')).toEqual([]);
      await off(me, 'SWIPE');
      expect(await rows(me)).toEqual([]);
      expect(await inOldTables(me)).toBe(0);
    });

    it('a check that says the app host never finds an app’s own device', async () => {
      const me = await h.member('OwnHost');
      const own = subscription('own');
      await on(me, 'SWIPE', own);
      expect(await stored(me, 'SWIPE', own.endpoint, true)).toBe(false);
      await call(me, 'put', '/notifications/push/SWIPE', { ...own, appHost: 'yes' }).expect(400);
    });

    it('an insert of the previous API, with no such column, is an app’s own device', async () => {
      const me = await h.member('OldInsert');
      await h.prisma.$executeRaw`
        INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, origin_app, locale)
        VALUES (gen_random_uuid(), ${me.id}::uuid, ${`https://push.example.test/${randomUUID()}/o`}, 'p', 'a', 'SWIPE', 'EN')`;
      expect((await rows(me)).map((row) => row.appHost)).toEqual([false]);
    });
  });

  it('says in the data export which device is the app host’s, with no endpoint', async () => {
    const me = await h.member('ExportShared');
    await on(me, 'SWIPE', subscription('shared', { appHost: true }));
    const res = await call(me, 'get', '/auth/me/export').expect(200);
    const text = JSON.stringify(res.body);
    expect(text).toContain('"appHost":true');
    expect(text).not.toContain('push.example.test');
  });
});
