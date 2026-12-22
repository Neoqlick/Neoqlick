import { beforeEach, describe, expect, it, vi } from 'vitest';
import { shellPushForgetAction, shellPushReleaseAction } from '@/app/[locale]/(shell)/push-actions';
import {
  cruisingPushOffAction,
  cruisingPushStatusAction,
  cruisingPushSubscribeAction,
  cruisingPushUnsubscribeAction,
} from '@/app/[locale]/cruising/push-actions';
import {
  swipePushOffAction,
  swipePushStatusAction,
  swipePushSubscribeAction,
  swipePushUnsubscribeAction,
} from '@/app/[locale]/swipe/push-actions';
import {
  pushOffAction,
  pushStatusAction,
  pushSubscribeAction,
  pushUnsubscribeAction,
} from '@/app/[locale]/videochat/push-actions';
import { getPushState } from '@/lib/api/notifications';

const client = vi.hoisted(() => ({ apiFetch: vi.fn() }));
const host = vi.hoisted(() => ({ webapp: null as string | null, name: null as string | null }));
vi.mock('@/lib/api/client', () => client);
vi.mock('@/lib/webapp-request', () => ({ requestWebapp: async () => host.webapp }));
vi.mock('@/lib/request-host', () => ({ requestHost: async () => host.name }));

const ENDPOINT = 'https://push.example.com/send/abc';
const SUBSCRIPTION = { endpoint: ENDPOINT, keys: { p256dh: 'p', auth: 'a' }, locale: 'es' };

beforeEach(() => {
  host.webapp = null;
  host.name = null;
  client.apiFetch.mockReset().mockResolvedValue(undefined);
});

/** What the browser could send besides a subscription: another app, a path, extra kinds. */
const FORGED = {
  ...SUBSCRIPTION,
  app: 'VIDEOCHAT',
  ':app': 'VIDEOCHAT',
  originApp: 'VIDEOCHAT',
  enableKinds: ['LIVE_STARTED'],
};

describe('subscribing fills :app from the action’s own route folder', () => {
  it.each([
    ['Cruising', cruisingPushSubscribeAction, 'CRUISING'],
    ['Swipe', swipePushSubscribeAction, 'SWIPE'],
    ['Videochat', pushSubscribeAction, 'VIDEOCHAT'],
  ] as const)('%s always sends PUT /notifications/push/%s', async (_name, action, app) => {
    for (const input of [
      SUBSCRIPTION,
      { ...FORGED, app: 'SWIPE' },
      { ...FORGED, app: 'CRUISING' },
    ]) {
      client.apiFetch.mockClear();
      expect(await action(input as never)).toEqual({ ok: true });
      expect(client.apiFetch).toHaveBeenCalledTimes(1);
      const [path, options] = client.apiFetch.mock.calls[0] as [
        string,
        { method: string; body: object },
      ];
      expect(path).toBe(`/notifications/push/${app}`);
      expect(options.method).toBe('PUT');
      // Only the subscription goes on: no app, no other kind, no field of the browser's own.
      expect(Object.keys(options.body).toSorted()).toEqual(['endpoint', 'keys', 'locale']);
    }
  });

  it('"Turn on for this device" (not the first enable) turns no kind on', async () => {
    await pushSubscribeAction(SUBSCRIPTION as never);
    await pushSubscribeAction(SUBSCRIPTION as never, false);
    for (const [, options] of client.apiFetch.mock.calls) {
      expect(options.body).not.toHaveProperty('enableKinds');
    }
  });

  it.each([
    ['Cruising', cruisingPushSubscribeAction, 'swipe'],
    ['Swipe', swipePushSubscribeAction, 'videochat'],
    ['Videochat', pushSubscribeAction, 'cruising'],
  ] as const)('%s refuses a request that came to another app’s host', async (_n, action, other) => {
    host.webapp = other;
    expect(await action(SUBSCRIPTION as never)).toEqual({ ok: false });
    expect(client.apiFetch).not.toHaveBeenCalled();
  });

  it.each([
    ['Cruising', cruisingPushSubscribeAction, 'CRUISING'],
    ['Swipe', swipePushSubscribeAction, 'SWIPE'],
    ['Videochat', pushSubscribeAction, 'VIDEOCHAT'],
  ] as const)(
    '%s says the device is the app host’s when the request came to it, and only then',
    async (_n, action, app) => {
      host.name = 'app.neoqlick.com';
      expect(await action({ ...SUBSCRIPTION, appHost: false } as never)).toEqual({ ok: true });
      expect(client.apiFetch.mock.calls[0]![0]).toBe(`/notifications/push/${app}`);
      expect(client.apiFetch.mock.calls[0]![1].body.appHost).toBe(true);
      // A page of any other host cannot make the claim.
      host.name = 'neoqlick.com';
      await action({ ...SUBSCRIPTION, appHost: true } as never);
      expect(client.apiFetch.mock.calls[1]![1].body).not.toHaveProperty('appHost');
    },
  );

  it('turns on only the kind its own screen offered ("someone is waiting" on Videochat)', async () => {
    await pushSubscribeAction(FORGED as never, true);
    expect(client.apiFetch.mock.calls[0]![1].body.enableKinds).toEqual(['WAITING']);
    await swipePushSubscribeAction(FORGED as never);
    expect(client.apiFetch.mock.calls[1]![1].body).not.toHaveProperty('enableKinds');
  });

  it('sends the browser’s time zone when it is one and drops it when it is not', async () => {
    await swipePushSubscribeAction({ ...SUBSCRIPTION, timeZone: 'Europe/Madrid' } as never);
    expect(client.apiFetch.mock.calls[0]![1].body.timeZone).toBe('Europe/Madrid');
    await swipePushSubscribeAction({ ...SUBSCRIPTION, timeZone: 'x'.repeat(65) } as never);
    expect(client.apiFetch.mock.calls[1]![1].body).not.toHaveProperty('timeZone');
  });

  it.each([
    ['not an object', null],
    ['a plain http endpoint', { ...SUBSCRIPTION, endpoint: 'http://push.example.com/x' }],
    ['no endpoint', { keys: SUBSCRIPTION.keys, locale: 'es' }],
    ['no keys', { endpoint: ENDPOINT, locale: 'es' }],
    ['an empty key', { ...SUBSCRIPTION, keys: { p256dh: '', auth: 'a' } }],
  ])('refuses %s without calling the API', async (_name, input) => {
    expect(await cruisingPushSubscribeAction(input as never)).toEqual({ ok: false });
    expect(client.apiFetch).not.toHaveBeenCalled();
  });

  it('says not ok, and nothing else, when the API refuses (409: notifications off or old rules)', async () => {
    client.apiFetch.mockRejectedValue(new Error('409'));
    expect(await swipePushSubscribeAction(SUBSCRIPTION as never)).toEqual({ ok: false });
  });
});

describe('unsubscribing', () => {
  it.each([
    cruisingPushUnsubscribeAction,
    swipePushUnsubscribeAction,
    pushUnsubscribeAction,
    shellPushForgetAction,
  ])('deletes the endpoint, and only a string endpoint', async (action) => {
    client.apiFetch.mockClear();
    expect(await action(ENDPOINT)).toEqual({ ok: true });
    expect(client.apiFetch).toHaveBeenCalledWith('/notifications/push', {
      method: 'DELETE',
      body: { endpoint: ENDPOINT },
      auth: 'required',
      forwardClientIp: true,
    });
    client.apiFetch.mockClear();
    expect(await action({ endpoint: ENDPOINT } as never)).toEqual({ ok: false });
    expect(await action('' as never)).toEqual({ ok: false });
    expect(client.apiFetch).not.toHaveBeenCalled();
  });
});

describe('asking whether this browser’s endpoint is stored', () => {
  it.each([
    ['Cruising', cruisingPushStatusAction, 'CRUISING'],
    ['Swipe', swipePushStatusAction, 'SWIPE'],
    ['Videochat', pushStatusAction, 'VIDEOCHAT'],
  ] as const)(
    '%s asks POST /notifications/push/%s/check with the endpoint only',
    async (_n, action, app) => {
      client.apiFetch.mockResolvedValue({ stored: true, secret: 'x' });
      expect(await action(ENDPOINT)).toEqual({ stored: true });
      expect(client.apiFetch).toHaveBeenCalledWith(
        `/notifications/push/${app}/check`,
        expect.objectContaining({ method: 'POST', body: { endpoint: ENDPOINT } }),
      );
    },
  );

  it('says not stored, without asking, for what is not an https endpoint', async () => {
    for (const endpoint of ['http://push.example.com/x', '', 'x'.repeat(2_001), 7]) {
      expect(await pushStatusAction(endpoint as never)).toEqual({ stored: false });
    }
    expect(client.apiFetch).not.toHaveBeenCalled();
  });

  it('says it could not tell (null) when the API is throttled or down', async () => {
    client.apiFetch.mockRejectedValue(new Error('429'));
    expect(await swipePushStatusAction(ENDPOINT)).toEqual({ stored: null });
  });
});

describe('the switches on the app host', () => {
  it.each([
    ['Cruising', cruisingPushOffAction, 'CRUISING'],
    ['Swipe', swipePushOffAction, 'SWIPE'],
    ['Videochat', pushOffAction, 'VIDEOCHAT'],
  ] as const)('%s off turns that app off and removes no device', async (_n, action, app) => {
    expect(await action()).toEqual({ ok: true });
    expect(client.apiFetch).toHaveBeenCalledTimes(1);
    expect(client.apiFetch).toHaveBeenCalledWith(
      '/notifications/preferences',
      expect.objectContaining({ method: 'PATCH', body: { apps: { [app]: { pushOn: false } } } }),
    );
    client.apiFetch.mockRejectedValue(new Error('503'));
    expect(await action()).toEqual({ ok: false });
  });

  it('asks whether the shared device is stored, which is every app’s', async () => {
    host.name = 'app.neoqlick.com';
    client.apiFetch.mockResolvedValue({ stored: true });
    await swipePushStatusAction(ENDPOINT);
    expect(client.apiFetch.mock.calls[0]![1].body).toEqual({ endpoint: ENDPOINT, appHost: true });
  });

  it('lets a subscription of another account go only on the app host, and says when it cannot tell', async () => {
    client.apiFetch.mockResolvedValue({ released: true });
    host.name = 'swipe.neoqlick.com';
    expect(await shellPushReleaseAction(ENDPOINT)).toEqual({ released: null });
    expect(client.apiFetch).not.toHaveBeenCalled();
    host.name = 'app.neoqlick.com';
    expect(await shellPushReleaseAction('javascript:1')).toEqual({ released: null });
    expect(await shellPushReleaseAction(ENDPOINT)).toEqual({ released: true });
    expect(client.apiFetch).toHaveBeenCalledWith(
      '/notifications/push/release',
      expect.objectContaining({ method: 'POST', body: { endpoint: ENDPOINT } }),
    );
    // An API that has no such route: the browser keeps what it has.
    client.apiFetch.mockRejectedValue(new Error('404'));
    expect(await shellPushReleaseAction(ENDPOINT)).toEqual({ released: null });
  });

  it('knows the older devices on the app host, and none on an app’s own', async () => {
    const devices = [
      { id: '1', originApp: 'SWIPE', appHost: true, createdAt: 'x' },
      { id: '2', originApp: 'CRUISING', appHost: false, createdAt: 'x' },
      // An API that does not say it yet: not offered for removal.
      { id: '3', originApp: 'SWIPE', createdAt: 'x' },
    ];
    client.apiFetch.mockImplementation(async (path: string) =>
      path === '/notifications/push'
        ? { publicKey: 'k', devices }
        : { apps: { SWIPE: { pushOn: true } } },
    );
    host.name = 'app.neoqlick.com';
    expect(await getPushState('SWIPE')).toMatchObject({
      shared: true,
      pushOn: true,
      older: [{ id: '2' }],
    });
    host.name = 'swipe.neoqlick.com';
    expect(await getPushState('SWIPE')).toMatchObject({ shared: false, older: [] });
  });
});
