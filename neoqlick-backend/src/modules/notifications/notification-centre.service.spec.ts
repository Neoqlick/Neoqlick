import { describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import { VIDEOCHAT_TERMS_VERSION } from '../../common/terms-versions.js';
import { NotificationCentreService } from './notification-centre.service.js';
import type { NotificationDevicesRepository } from './notification-devices.repository.js';
import type { NotificationPreferencesRepository } from './notification-preferences.repository.js';
import { PUSH_BODY } from './notification-copy.js';
import type { NotificationsRepository } from './notifications.repository.js';

const ME = '11111111-1111-4111-8111-111111111111';
const ACTOR = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-12-18T10:00:00Z');
const input = {
  endpoint: 'https://push.example.test/abc',
  keys: { p256dh: 'p', auth: 'a' },
  locale: 'es' as const,
};

function setup(over: { vapid?: boolean; terms?: string | null; zone?: string | null } = {}) {
  const repository = {
    standing: vi
      .fn()
      .mockResolvedValue(
        over.terms === null ? null : { suspended: false, termsVersion: over.terms ?? 'c1' },
      ),
    settingsOf: vi.fn().mockResolvedValue(over.zone ? { timeZone: over.zone } : null),
    list: vi.fn().mockResolvedValue([]),
    actorNames: vi.fn().mockResolvedValue(new Map()),
  };
  const devices = {
    subscribe: vi.fn().mockResolvedValue(undefined),
    holdsDevice: vi.fn().mockResolvedValue(true),
    removeByEndpoint: vi.fn().mockResolvedValue(1),
    removeOwned: vi.fn().mockResolvedValue(1),
  };
  const preferences = { patch: vi.fn().mockResolvedValue(undefined) };
  const config = {
    cruisingTermsVersion: 'c1',
    vapid: over.vapid === false ? undefined : { publicKey: 'pub' },
  };
  const service = new NotificationCentreService(
    repository as unknown as NotificationsRepository,
    devices as unknown as NotificationDevicesRepository,
    preferences as unknown as NotificationPreferencesRepository,
    config as unknown as AppConfigService,
  );
  return { service, repository, devices, preferences };
}

describe('NotificationCentreService.subscribe', () => {
  it('stores a device of the app with its language, and the zone only when sent', async () => {
    const t = setup();
    await t.service.subscribe(ME, 'CRUISING', { ...input, timeZone: 'Europe/Madrid' }, NOW);
    expect(t.devices.subscribe).toHaveBeenCalledWith({
      device: {
        userId: ME,
        endpoint: input.endpoint,
        p256dh: 'p',
        auth: 'a',
        originApp: 'CRUISING',
        appHost: false,
        locale: 'ES',
      },
      enableKinds: [],
      timeZone: 'Europe/Madrid',
      now: NOW,
    });
    await t.service.subscribe(ME, 'CRUISING', input, NOW);
    expect(t.devices.subscribe).toHaveBeenLastCalledWith(
      expect.objectContaining({ timeZone: undefined }),
    );
  });

  it('answers 409 while push is off on the server, with nothing written', async () => {
    const t = setup({ vapid: false });
    await expect(t.service.subscribe(ME, 'CRUISING', input, NOW)).rejects.toMatchObject({
      status: 409,
    });
    expect(t.devices.subscribe).not.toHaveBeenCalled();
  });

  it.each([
    ['the rules are not the current ones', { terms: 'old' }],
    ['the app was never entered', { terms: null }],
  ])('answers 409 when %s', async (_name, over) => {
    const t = setup(over);
    await expect(t.service.subscribe(ME, 'CRUISING', input, NOW)).rejects.toMatchObject({
      status: 409,
    });
    expect(t.devices.subscribe).not.toHaveBeenCalled();
  });

  it('turns on only the default-off kinds of its own app that can be pushed', async () => {
    const videochat = setup({ terms: VIDEOCHAT_TERMS_VERSION });
    await videochat.service.subscribe(ME, 'VIDEOCHAT', { ...input, enableKinds: ['WAITING'] }, NOW);
    expect(videochat.devices.subscribe).toHaveBeenCalledWith(
      expect.objectContaining({ enableKinds: ['WAITING'] }),
    );
    const cruising = setup();
    for (const kind of ['MESSAGE', 'VISITS', 'WAITING', 'NOT_A_KIND']) {
      await expect(
        cruising.service.subscribe(ME, 'CRUISING', { ...input, enableKinds: [kind] }, NOW),
      ).rejects.toMatchObject({ status: 400 });
    }
    expect(cruising.devices.subscribe).not.toHaveBeenCalled();
  });

  it('refuses a time zone that is not an IANA one', async () => {
    const t = setup();
    await expect(
      t.service.subscribe(ME, 'CRUISING', { ...input, timeZone: 'Mars/Olympus' }, NOW),
    ).rejects.toMatchObject({ status: 400 });
    expect(t.devices.subscribe).not.toHaveBeenCalled();
  });
});

describe('NotificationCentreService.patchPreferences', () => {
  it('refuses quiet hours without any zone, stored or sent', async () => {
    const t = setup();
    await expect(
      t.service.patchPreferences(ME, { settings: { quietEnabled: true } }),
    ).rejects.toMatchObject({ status: 400 });
    expect(t.preferences.patch).not.toHaveBeenCalled();
  });

  it('accepts them with a stored zone or a zone in the same request', async () => {
    const stored = setup({ zone: 'Europe/Madrid' });
    vi.spyOn(stored.service, 'preferencesOf').mockResolvedValue({} as never);
    await stored.service.patchPreferences(ME, { settings: { quietEnabled: true } });
    expect(stored.preferences.patch).toHaveBeenCalledTimes(1);
    const sent = setup();
    vi.spyOn(sent.service, 'preferencesOf').mockResolvedValue({} as never);
    await sent.service.patchPreferences(ME, {
      settings: { quietEnabled: true, timeZone: 'Europe/Madrid' },
    });
    expect(sent.preferences.patch).toHaveBeenCalledTimes(1);
  });

  it('turns an app off by its switch and only that', async () => {
    const t = setup();
    vi.spyOn(t.service, 'preferencesOf').mockResolvedValue({} as never);
    await t.service.patchPreferences(ME, { apps: { SWIPE: { pushOn: false } } });
    expect(t.preferences.patch).toHaveBeenCalledWith(ME, {
      settings: undefined,
      kinds: undefined,
      appsOff: ['SWIPE'],
    });
  });
});

describe('NotificationCentreService.list', () => {
  it('rejects a cursor that is not one of ours', async () => {
    const t = setup();
    await expect(
      t.service.list(ME, { cursor: 'not-a-cursor', limit: 20 } as never, NOW),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('asks for one more than the page to know there is a next one', async () => {
    const t = setup();
    await t.service.list(ME, { limit: 20 } as never, NOW);
    expect(t.repository.list).toHaveBeenCalledWith(ME, expect.objectContaining({ take: 21 }));
  });

  it('names the actor of an app, but not in an app where the viewer is suspended', async () => {
    const t = setup();
    const row = (app: 'CRUISING' | 'SWIPE', id: string) => ({
      id,
      app,
      kind: 'MESSAGE',
      actorId: ACTOR,
      data: {},
      readAt: null,
      createdAt: NOW,
    });
    t.repository.list.mockResolvedValue([row('CRUISING', 'a'), row('SWIPE', 'b')]);
    t.repository.actorNames.mockResolvedValue(new Map([[ACTOR, 'pier_fan']]));
    t.repository.standing.mockImplementation(async (_user: string, app: string) => ({
      suspended: app === 'SWIPE',
      termsVersion: 'c1',
    }));
    const { items } = await t.service.list(ME, { limit: 20 } as never, NOW);
    expect(items.find((item) => item.app === 'CRUISING')?.actor).toEqual({ name: 'pier_fan' });
    expect(items.find((item) => item.app === 'SWIPE')?.actor).toBeUndefined();
    expect(t.repository.actorNames).toHaveBeenCalledTimes(1);
  });
});

describe('the push text', () => {
  it('exists in the seven languages, written apart and never empty', () => {
    expect(Object.keys(PUSH_BODY).toSorted()).toEqual([
      'de',
      'en',
      'es',
      'fr',
      'it',
      'pt',
      'pt-br',
    ]);
    expect(new Set(Object.values(PUSH_BODY)).size).toBe(7);
    for (const body of Object.values(PUSH_BODY)) expect(body.length).toBeGreaterThan(5);
    expect(PUSH_BODY.en).toBe('You have something new.');
    expect(PUSH_BODY.es).toBe('Tienes una novedad.');
    // Brazil says você; Portugal tu.
    expect(PUSH_BODY['pt-br']).toBe('Você tem uma novidade.');
    expect(PUSH_BODY.pt).toBe('Tens uma novidade.');
  });
});

describe('NotificationCentreService.deviceStored', () => {
  it('asks the repository for the caller, the app and the exact endpoint', async () => {
    const t = setup();
    await expect(t.service.deviceStored(ME, 'SWIPE', input.endpoint)).resolves.toEqual({
      stored: true,
    });
    expect(t.devices.holdsDevice).toHaveBeenCalledWith(ME, 'SWIPE', input.endpoint, false);
    await t.service.deviceStored(ME, 'SWIPE', input.endpoint, true);
    expect(t.devices.holdsDevice).toHaveBeenLastCalledWith(ME, 'SWIPE', input.endpoint, true);
  });

  it('answers false when nothing is stored, with no standing or server check', async () => {
    const t = setup({ vapid: false, terms: null });
    t.devices.holdsDevice.mockResolvedValue(false);
    await expect(t.service.deviceStored(ME, 'CRUISING', input.endpoint)).resolves.toEqual({
      stored: false,
    });
    expect(t.repository.standing).not.toHaveBeenCalled();
  });
});
