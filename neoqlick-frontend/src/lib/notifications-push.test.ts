import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cruisingPushSubscribeAction,
  cruisingPushUnsubscribeAction,
} from '@/app/[locale]/cruising/push-actions';
import {
  swipePushSubscribeAction,
  swipePushUnsubscribeAction,
} from '@/app/[locale]/swipe/push-actions';
import { pushSubscribeAction, pushUnsubscribeAction } from '@/app/[locale]/videochat/push-actions';

const client = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('@/lib/api/client', () => client);

const ENDPOINT = 'https://push.example.com/send/abc';
const SUBSCRIPTION = { endpoint: ENDPOINT, keys: { p256dh: 'p', auth: 'a' }, locale: 'es' };

beforeEach(() => {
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
      expect(Object.keys(options.body).toSorted()).toEqual(
        app === 'VIDEOCHAT'
          ? ['enableKinds', 'endpoint', 'keys', 'locale']
          : ['endpoint', 'keys', 'locale'],
      );
    }
  });

  it('turns on only the kind its own screen offered ("someone is waiting" on Videochat)', async () => {
    await pushSubscribeAction(FORGED as never);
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
  it.each([cruisingPushUnsubscribeAction, swipePushUnsubscribeAction, pushUnsubscribeAction])(
    'deletes the endpoint, and only a string endpoint',
    async (action) => {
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
    },
  );
});
