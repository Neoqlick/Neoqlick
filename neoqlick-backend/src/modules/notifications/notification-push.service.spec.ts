import { describe, expect, it, vi } from 'vitest';
import { SWIPE_TERMS_VERSION, VIDEOCHAT_TERMS_VERSION } from '../../common/terms-versions.js';
import type { AppConfigService } from '../../config/app-config.service.js';
import type { NotificationDevicesRepository } from './notification-devices.repository.js';
import { PUSH_BODY, PUSH_TITLE } from './notification-copy.js';
import { NotificationPushService } from './notification-push.service.js';
import type { NotificationsRepository } from './notifications.repository.js';
import type { NotificationsService } from './notifications.service.js';

const ME = '11111111-1111-4111-8111-111111111111';
const THEM = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-12-18T14:00:00Z');
const VERSIONS = { cruisingTermsVersion: 'c1' };
const TERMS = { CRUISING: 'c1', SWIPE: SWIPE_TERMS_VERSION, VIDEOCHAT: VIDEOCHAT_TERMS_VERSION };
const VAPID = { publicKey: 'pub', privateKey: 'priv', subject: 'mailto:hello@neoqlick.com' };

type Entry = {
  id: string;
  userId: string;
  app: 'CRUISING' | 'SWIPE' | 'VIDEOCHAT';
  kind: string;
  actorId: string | null;
  readAt: Date | null;
  expiresAt: Date;
};

const entryOf = (over: Partial<Entry> = {}): Entry => ({
  id: 'e1',
  userId: ME,
  app: 'CRUISING',
  kind: 'MESSAGE',
  actorId: THEM,
  readAt: null,
  expiresAt: new Date(NOW.getTime() + 86_400_000),
  ...over,
});

const device = (id: string, locale: 'EN' | 'ES' | 'FR' = 'EN') => ({
  id,
  endpoint: `https://push.example.test/${id}`,
  p256dh: 'p',
  auth: 'a',
  locale,
});

interface Setup {
  entry?: Entry | null;
  vapid?: typeof VAPID | undefined;
  suspended?: boolean;
  terms?: string;
  pushOn?: boolean;
  preferences?: { app: string; kind: string; centre: boolean; push: boolean }[];
  blocked?: boolean;
  settings?: {
    timeZone: string | null;
    quietEnabled: boolean;
    quietFrom: string;
    quietTo: string;
  } | null;
  devices?: ReturnType<typeof device>[];
  reserve?: string | null;
  sendFails?: (target: string) => number | null;
}

function setup(options: Setup = {}) {
  const entry = options.entry === undefined ? entryOf() : options.entry;
  const repository = {
    entry: vi.fn().mockResolvedValue(entry),
    standing: vi.fn().mockResolvedValue({
      suspended: options.suspended ?? false,
      termsVersion: options.terms ?? 'c1',
    }),
    preferencesOf: vi.fn().mockResolvedValue(options.preferences ?? []),
    blockedNow: vi.fn().mockResolvedValue(options.blocked ?? false),
    settingsOf: vi.fn().mockResolvedValue(options.settings ?? null),
    markPushed: vi.fn().mockResolvedValue(undefined),
  };
  const devices = {
    appSetting: vi.fn().mockResolvedValue({ pushOn: options.pushOn ?? true }),
    devicesFor: vi.fn().mockResolvedValue(options.devices ?? [device('d1')]),
    markAccepted: vi.fn().mockResolvedValue(undefined),
    removeByEndpoint: vi.fn().mockResolvedValue(1),
  };
  const notifications = {
    create: vi.fn().mockResolvedValue({ outcome: 'created', id: 'e1' }),
    reservePush: vi
      .fn()
      .mockResolvedValue(options.reserve === undefined ? '2026-12-18' : options.reserve),
    releasePush: vi.fn().mockResolvedValue(undefined),
  };
  const config = {
    ...VERSIONS,
    vapid: 'vapid' in options ? options.vapid : VAPID,
  };
  const service = new NotificationPushService(
    repository as unknown as NotificationsRepository,
    devices as unknown as NotificationDevicesRepository,
    notifications as unknown as NotificationsService,
    config as unknown as AppConfigService,
  );
  const sent: {
    endpoint: string;
    payload: Record<string, string>;
    options: Record<string, unknown>;
  }[] = [];
  vi.spyOn(service, 'send').mockImplementation((target, payload, requestOptions) => {
    const status = options.sendFails?.(target.endpoint) ?? null;
    if (status !== null) {
      return Promise.reject(Object.assign(new Error('refused'), { statusCode: status }));
    }
    sent.push({
      endpoint: target.endpoint,
      payload: JSON.parse(payload) as Record<string, string>,
      options: requestOptions as Record<string, unknown>,
    });
    return Promise.resolve({});
  });
  return { service, repository, devices, notifications, sent };
}

const quiet = (timeZone: string | null) => ({
  timeZone,
  quietEnabled: true,
  quietFrom: '23:00',
  quietTo: '08:00',
});

describe('NotificationPushService.push', () => {
  it('sends the same discreet four-field payload whatever the kind, in the device language', async () => {
    const kinds: [Entry['app'], string][] = [
      ['CRUISING', 'MESSAGE'],
      ['CRUISING', 'SAFETY_ALERT'],
      ['SWIPE', 'MATCH'],
      ['VIDEOCHAT', 'INCOMING_CALL'],
    ];
    const bodies = new Set<string>();
    for (const [app, kind] of kinds) {
      const t = setup({
        entry: entryOf({ app, kind }),
        terms: TERMS[app],
        devices: [device('d1', 'ES')],
      });
      expect(await t.service.push('e1', NOW)).toBe(true);
      const [message] = t.sent;
      expect(Object.keys(message!.payload).toSorted()).toEqual(['body', 'tag', 'title', 'url']);
      expect(message!.payload.title).toBe(PUSH_TITLE);
      expect(message!.payload.tag).toBe('nq-e1');
      bodies.add(message!.payload.body!);
      expect(message!.payload.title + message!.payload.body).not.toMatch(
        /message|match|call|alert|swipe|cruising/i,
      );
    }
    expect([...bodies]).toEqual([PUSH_BODY.es]);
  });

  it('uses 6 hours and normal urgency, 5 minutes and high for a call, high with 6 hours for a safety alert', async () => {
    const normal = setup();
    await normal.service.push('e1', NOW);
    expect(normal.sent[0]!.options).toMatchObject({ TTL: 6 * 3600, urgency: 'normal' });

    const call = setup({
      entry: entryOf({ app: 'VIDEOCHAT', kind: 'INCOMING_CALL' }),
      terms: TERMS.VIDEOCHAT,
    });
    await call.service.push('e1', NOW);
    expect(call.sent[0]!.options).toMatchObject({ TTL: 300, urgency: 'high' });

    const alert = setup({ entry: entryOf({ kind: 'SAFETY_ALERT', actorId: null }) });
    await alert.service.push('e1', NOW);
    expect(alert.sent[0]!.options).toMatchObject({ TTL: 6 * 3600, urgency: 'high' });
  });

  it('keeps the push of a Live that started for 10 minutes only, with normal urgency', async () => {
    const live = setup({
      entry: entryOf({ app: 'SWIPE', kind: 'LIVE_STARTED' }),
      terms: TERMS.SWIPE,
    });
    expect(await live.service.push('e1', NOW)).toBe(true);
    expect(live.sent[0]!.options).toMatchObject({ TTL: 600, urgency: 'normal' });
  });

  it('keeps the push of a reminder for 10 minutes only, with normal urgency', async () => {
    const live = setup({
      entry: entryOf({ app: 'SWIPE', kind: 'LIVE_REMINDER' }),
      terms: TERMS.SWIPE,
    });
    expect(await live.service.push('e1', NOW)).toBe(true);
    expect(live.sent[0]!.options).toMatchObject({ TTL: 600, urgency: 'normal' });
  });

  it("sends only to the devices of the entry's own app, with no fallback", async () => {
    const t = setup({ devices: [] });
    expect(await t.service.push('e1', NOW)).toBe(false);
    expect(t.devices.devicesFor).toHaveBeenCalledWith(ME, 'CRUISING');
    expect(t.sent).toEqual([]);
    const swipe = setup({ entry: entryOf({ app: 'SWIPE', kind: 'MATCH' }), terms: TERMS.SWIPE });
    await swipe.service.push('e1', NOW);
    expect(swipe.devices.devicesFor).toHaveBeenCalledWith(ME, 'SWIPE');
  });

  it('keeps the page of each host in the language the host speaks', async () => {
    const cruising = setup({ devices: [device('d1', 'FR')] });
    await cruising.service.push('e1', NOW);
    expect(cruising.sent[0]!.payload.url).toBe('/fr/messages');
    const swipe = setup({
      entry: entryOf({ app: 'SWIPE', kind: 'MESSAGE' }),
      terms: TERMS.SWIPE,
      devices: [device('d1', 'FR')],
    });
    await swipe.service.push('e1', NOW);
    // Swipe's host speaks all six languages, like Cruising's.
    expect(swipe.sent[0]!.payload.url).toBe('/fr/matches');
    const videochat = setup({
      entry: entryOf({ app: 'VIDEOCHAT', kind: 'INCOMING_CALL' }),
      terms: TERMS.VIDEOCHAT,
      devices: [device('d1', 'FR')],
    });
    await videochat.service.push('e1', NOW);
    expect(videochat.sent[0]!.payload.url).toBe('/fr/contacts');
  });

  describe('the checks, in order', () => {
    it.each([
      ['push is off for the whole site', { vapid: undefined }],
      ['the app is suspended', { suspended: true }],
      ['the terms are old', { terms: 'old' }],
      ["the app's push switch is off", { pushOn: false }],
      [
        "the kind's push is off",
        { preferences: [{ app: 'CRUISING', kind: 'MESSAGE', centre: true, push: false }] },
      ],
      ['a block now exists', { blocked: true }],
      ['the entry is already read', { entry: entryOf({ readAt: NOW }) }],
      ['the entry expired', { entry: entryOf({ expiresAt: NOW }) }],
      ['there is no entry', { entry: null }],
      ['there is no device', { devices: [] }],
    ] as [string, Setup][])('sends nothing when %s', async (_name, options) => {
      const t = setup(options);
      expect(await t.service.push('e1', NOW)).toBe(false);
      expect(t.sent).toEqual([]);
    });

    it('checks the block at the time of sending, not at the time of writing', async () => {
      const t = setup({ blocked: true });
      await t.service.push('e1', NOW);
      expect(t.repository.blockedNow).toHaveBeenCalledWith(ME, THEM);
      expect(t.notifications.reservePush).not.toHaveBeenCalled();
    });

    it('does not check a block for an entry that has no actor', async () => {
      const t = setup({ entry: entryOf({ kind: 'MEDIA_REMOVED', actorId: null }) });
      await t.service.push('e1', NOW);
      expect(t.repository.blockedNow).not.toHaveBeenCalled();
    });

    it('never pushes a kind that is only for the centre (profile visits)', async () => {
      const t = setup({ entry: entryOf({ kind: 'VISITS', actorId: null }) });
      expect(await t.service.push('e1', NOW)).toBe(false);
      expect(t.sent).toEqual([]);
    });
  });

  describe('quiet hours', () => {
    // 14:00 UTC is 15:00 in Madrid; 22:30 UTC is 23:30 there.
    const NIGHT = new Date('2026-12-18T22:30:00Z');

    it('holds a push inside the hours, in the stored zone, and writes nothing else', async () => {
      const t = setup({ settings: quiet('Europe/Madrid') });
      expect(await t.service.push('e1', NIGHT)).toBe(false);
      expect(t.sent).toEqual([]);
      expect(t.notifications.reservePush).not.toHaveBeenCalled();
    });

    it('sends outside the hours', async () => {
      const t = setup({ settings: quiet('Europe/Madrid') });
      expect(await t.service.push('e1', NOW)).toBe(true);
    });

    it('applies nothing without a stored zone (the hours are not guessed)', async () => {
      const t = setup({ settings: quiet(null) });
      expect(await t.service.push('e1', NIGHT)).toBe(true);
    });

    it('lets a call and a safety alert through the quiet hours', async () => {
      const call = setup({
        entry: entryOf({ app: 'VIDEOCHAT', kind: 'INCOMING_CALL' }),
        terms: TERMS.VIDEOCHAT,
        settings: quiet('Europe/Madrid'),
      });
      expect(await call.service.push('e1', NIGHT)).toBe(true);
      const alert = setup({
        entry: entryOf({ kind: 'SAFETY_ALERT', actorId: null }),
        settings: quiet('Europe/Madrid'),
      });
      expect(await alert.service.push('e1', NIGHT)).toBe(true);
    });
  });

  describe('the daily limit', () => {
    it('holds a limited kind once the day is full', async () => {
      const t = setup({
        entry: entryOf({ kind: 'FAVORITE_ACTIVITY', actorId: null }),
        reserve: null,
      });
      expect(await t.service.push('e1', NOW)).toBe(false);
      expect(t.sent).toEqual([]);
    });

    it('does not count a kind the limit does not apply to, nor an urgent one', async () => {
      const decision = setup({
        entry: entryOf({ kind: 'MEDIA_REMOVED', actorId: null }),
        reserve: null,
      });
      expect(await decision.service.push('e1', NOW)).toBe(true);
      expect(decision.notifications.reservePush).not.toHaveBeenCalled();
      const alert = setup({
        entry: entryOf({ kind: 'SAFETY_ALERT', actorId: null }),
        reserve: null,
      });
      expect(await alert.service.push('e1', NOW)).toBe(true);
      expect(alert.notifications.reservePush).not.toHaveBeenCalled();
      const call = setup({
        entry: entryOf({ app: 'VIDEOCHAT', kind: 'INCOMING_CALL' }),
        terms: TERMS.VIDEOCHAT,
        reserve: null,
      });
      expect(await call.service.push('e1', NOW)).toBe(true);
    });

    it('gives the slot back when no device accepts the push', async () => {
      const t = setup({
        entry: entryOf({ kind: 'FAVORITE_ACTIVITY', actorId: null }),
        sendFails: () => 500,
      });
      expect(await t.service.push('e1', NOW)).toBe(false);
      expect(t.notifications.releasePush).toHaveBeenCalledWith(ME, '2026-12-18');
    });

    it('keeps the slot when at least one device accepts', async () => {
      const t = setup({
        entry: entryOf({ kind: 'FAVORITE_ACTIVITY', actorId: null }),
        devices: [device('ok'), device('bad')],
        sendFails: (endpoint) => (endpoint.endsWith('bad') ? 500 : null),
      });
      expect(await t.service.push('e1', NOW)).toBe(true);
      expect(t.notifications.releasePush).not.toHaveBeenCalled();
      expect(t.repository.markPushed).toHaveBeenCalledWith('e1', NOW);
    });
  });

  describe('a device the push service reports gone', () => {
    it.each([404, 410])('is deleted on a %s, and any other failure keeps it', async (status) => {
      const t = setup({
        devices: [device('gone'), device('flaky')],
        sendFails: (endpoint) => (endpoint.endsWith('gone') ? status : 503),
      });
      await t.service.push('e1', NOW);
      expect(t.devices.removeByEndpoint).toHaveBeenCalledTimes(1);
      expect(t.devices.removeByEndpoint).toHaveBeenCalledWith('https://push.example.test/gone');
    });
  });

  it('writes then pushes through notify, and does not push a folded-away or skipped result', async () => {
    const t = setup();
    expect(
      await t.service.notify({ userId: ME, app: 'CRUISING', kind: 'MESSAGE', now: NOW }),
    ).toEqual({ outcome: 'created', id: 'e1' });
    expect(t.sent).toHaveLength(1);
    const skipped = setup();
    skipped.notifications.create.mockResolvedValue({ outcome: 'skipped', reason: 'blocked' });
    await skipped.service.notify({ userId: ME, app: 'CRUISING', kind: 'MESSAGE', now: NOW });
    expect(skipped.sent).toEqual([]);
    const only = setup();
    await only.service.createOnly({ userId: ME, app: 'CRUISING', kind: 'MESSAGE', now: NOW });
    expect(only.sent).toEqual([]);
  });

  it('never throws, whatever fails underneath', async () => {
    const t = setup();
    t.repository.entry.mockRejectedValue(new Error('database is down'));
    await expect(t.service.push('e1', NOW)).resolves.toBe(false);
  });
});

describe('NotificationPushService.direct', () => {
  it('sends the same discreet text with no entry, to the devices of the app only', async () => {
    const t = setup({ devices: [device('d1', 'ES')] });
    expect(
      await t.service.direct(ME, 'CRUISING', { urgent: true, ttl: 600, path: '/me#timer' }, NOW),
    ).toBe(1);
    expect(t.devices.devicesFor).toHaveBeenCalledWith(ME, 'CRUISING');
    expect(t.sent[0]!.payload).toMatchObject({
      title: 'Neoqlick',
      body: PUSH_BODY.es,
      url: '/es/me#timer',
    });
    expect(t.sent[0]!.options).toMatchObject({ TTL: 600, urgency: 'high' });
  });

  it('keeps the standing and switch checks, and quiet hours unless urgent', async () => {
    const night = new Date('2026-12-18T22:30:00Z');
    const settings = {
      timeZone: 'Europe/Madrid',
      quietEnabled: true,
      quietFrom: '23:00',
      quietTo: '08:00',
    };
    const reminder = { urgent: false, ttl: 86_400, path: '/me#health' };
    expect(await setup({ settings }).service.direct(ME, 'CRUISING', reminder, night)).toBe(0);
    expect(
      await setup({ settings }).service.direct(
        ME,
        'CRUISING',
        { ...reminder, urgent: true },
        night,
      ),
    ).toBe(1);
    expect(await setup({ suspended: true }).service.direct(ME, 'CRUISING', reminder, NOW)).toBe(0);
    expect(await setup({ pushOn: false }).service.direct(ME, 'CRUISING', reminder, NOW)).toBe(0);
    expect(await setup({ vapid: undefined }).service.direct(ME, 'CRUISING', reminder, NOW)).toBe(0);
  });
});
