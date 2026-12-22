// @vitest-environment happy-dom
import type { ReactNode } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PushToggle } from './PushToggle';

vi.mock('next-intl', () => {
  const translate = (key: string) => key;
  return {
    useTranslations: (namespace: string) => (key: string) => `${namespace}.${translate(key)}`,
  };
});
vi.mock('@/components/ui/Alert', () => ({
  Alert: ({ children }: { children: ReactNode }) => <p>{children}</p>,
}));
vi.mock('@/components/ui/Button', () => ({
  Button: ({
    children,
    ...rest
  }: {
    children: ReactNode;
    onClick?: () => void;
    disabled?: boolean;
  }) => (
    <button type="button" onClick={rest.onClick} disabled={rest.disabled}>
      {children}
    </button>
  ),
}));
vi.mock('@/app/[locale]/videochat/push-actions', () => ({
  pushOffAction: vi.fn(),
  pushStatusAction: vi.fn(),
  pushSubscribeAction: vi.fn(),
  pushUnsubscribeAction: vi.fn(),
}));
vi.mock('./pwa', () => ({ isIosNotInstalled: () => false }));

const ENDPOINT = 'https://push.example.com/send/mine';
let container: HTMLDivElement;
let root: Root;
const unsubscribeBrowser = vi.fn();
const status = vi.fn();
const subscribe = vi.fn();
const unsubscribe = vi.fn();
const off = vi.fn();
const register = vi.fn();

function browser(subscribed: boolean) {
  const subscription = {
    endpoint: ENDPOINT,
    unsubscribe: unsubscribeBrowser,
    toJSON: () => ({ endpoint: ENDPOINT, keys: { p256dh: 'p', auth: 'a' } }),
  };
  const manager = {
    getSubscription: async () => (subscribed ? subscription : null),
    subscribe: async () => subscription,
  };
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      getRegistration: async () => ({ pushManager: manager }),
      register: async (script: string) => {
        register(script);
        return { pushManager: manager };
      },
      ready: Promise.resolve(),
    },
  });
  vi.stubGlobal('PushManager', class {});
  vi.stubGlobal('Notification', {
    permission: 'granted',
    requestPermission: async () => 'granted',
  });
}

async function render(pushOn: boolean | null, shared = false) {
  await act(async () => {
    root.render(
      <PushToggle
        publicKey="AAAA"
        locale="en"
        pushOn={pushOn}
        statusAction={status}
        subscribeAction={subscribe}
        unsubscribeAction={unsubscribe}
        shared={shared}
        offAction={off}
        older={<i>older devices</i>}
      />,
    );
  });
}
const text = () => container.textContent;
const cleanup = () => {
  act(() => root.unmount());
  root = createRoot(container);
};
const press = async () => {
  await act(async () => {
    container.querySelector('button')!.click();
  });
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  for (const mock of [unsubscribeBrowser, status, subscribe, unsubscribe, off, register])
    mock.mockReset();
  subscribe.mockResolvedValue({ ok: true });
  unsubscribeBrowser.mockResolvedValue(true);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('the push toggle reconciles with the server by this browser’s own endpoint', () => {
  it('is on when push is on, the browser has a subscription and that endpoint is stored', async () => {
    browser(true);
    status.mockResolvedValue({ stored: true });
    await render(true);
    expect(status).toHaveBeenCalledWith(ENDPOINT);
    expect(text()).toContain('Videochat.push.on');
    expect(text()).toContain('Videochat.push.disable');
  });

  it.each([
    [
      'the endpoint is not stored (another device, a removed one, another account on a shared browser)',
      true,
      { stored: false },
    ],
    ['the browser has no subscription', false, { stored: true }],
  ])(
    'says "off on this device" and subscribes only on the press, when %s',
    async (_n, subscribed, answer) => {
      browser(subscribed);
      status.mockResolvedValue(answer);
      await render(true);
      expect(text()).toContain('Notifications.push.offHere');
      expect(text()).toContain('Notifications.push.enableHere');
      expect(subscribe).not.toHaveBeenCalled();
      await press();
      expect(subscribe).toHaveBeenCalledTimes(1);
      // Not the first enable: the app does not turn a kind on by itself.
      expect(subscribe.mock.calls[0]![1]).toBe(false);
      expect(text()).toContain('Videochat.push.on');
    },
  );

  it('keeps the device as on when the check could not be answered (throttled)', async () => {
    browser(true);
    status.mockResolvedValue({ stored: null });
    await render(true);
    expect(text()).toContain('Videochat.push.on');
    expect(text()).not.toContain('offHere');
  });

  it('drops the browser’s subscription and shows off when push is off for the account', async () => {
    browser(true);
    await render(false);
    expect(unsubscribeBrowser).toHaveBeenCalledTimes(1);
    expect(status).not.toHaveBeenCalled();
    expect(text()).not.toContain('offHere');
    expect(text()).toContain('Videochat.push.enable');
    expect(subscribe).not.toHaveBeenCalled();
    await press();
    // The first enable: the app may turn its own kind on.
    expect(subscribe.mock.calls[0]![1]).toBe(true);
  });

  it('with the switch unreadable (null) never unsubscribes or subscribes on load, and shows the browser’s state', async () => {
    browser(true);
    status.mockResolvedValue({ stored: true });
    await render(null);
    expect(unsubscribeBrowser).not.toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();
    expect(text()).toContain('Videochat.push.on');
    cleanup();
    browser(false);
    await render(null);
    expect(unsubscribeBrowser).not.toHaveBeenCalled();
    expect(text()).toContain('Videochat.push.enable');
    expect(text()).not.toContain('offHere');
    await press();
    // Not a known "off": the first-enable offer is not made.
    expect(subscribe.mock.calls[0]![1]).toBe(false);
  });
});

describe('on the app host, whose one subscription is the three apps’', () => {
  it('keeps the subscription when this app is off: another app may be using it', async () => {
    browser(true);
    await render(false, true);
    expect(unsubscribeBrowser).not.toHaveBeenCalled();
    expect(text()).toContain('Videochat.push.enable');
    expect(text()).not.toContain('older devices');
  });

  it('turns on with the app host’s worker and shows the older devices then', async () => {
    browser(true);
    await render(false, true);
    await press();
    expect(register).toHaveBeenCalledWith('/app-sw.js');
    expect(text()).toContain('Videochat.push.on');
    expect(text()).toContain('older devices');
  });

  it('turns this app off and leaves the browser and its stored device alone', async () => {
    browser(true);
    status.mockResolvedValue({ stored: true });
    off.mockResolvedValue({ ok: true });
    await render(true, true);
    expect(text()).toContain('Notifications.push.turnOff');
    await press();
    expect(off).toHaveBeenCalledTimes(1);
    expect(unsubscribe).not.toHaveBeenCalled();
    expect(unsubscribeBrowser).not.toHaveBeenCalled();
    expect(text()).toContain('Videochat.push.enable');
  });

  it('stays on, with the error, when it could not be turned off', async () => {
    browser(true);
    status.mockResolvedValue({ stored: true });
    off.mockResolvedValue({ ok: false });
    await render(true, true);
    await press();
    expect(text()).toContain('Videochat.push.on');
    expect(text()).toContain('Videochat.push.error');
  });

  it('a refused switch drops only a subscription it has just made', async () => {
    subscribe.mockResolvedValue({ ok: false });
    browser(true);
    await render(false, true);
    await press();
    expect(text()).toContain('Videochat.push.error');
    expect(unsubscribeBrowser).not.toHaveBeenCalled();
    cleanup();
    browser(false);
    await render(false, true);
    await press();
    expect(unsubscribeBrowser).toHaveBeenCalledTimes(1);
  });
});
