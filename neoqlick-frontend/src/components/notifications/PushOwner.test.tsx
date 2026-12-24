// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withPushLock } from '@/lib/push-lock';
import { PushOwner } from './PushOwner';

const ENDPOINT = 'https://push.example.com/send/shared';
const release = vi.fn();
const drop = vi.fn();
let root: Root;

/** The browser: its one subscription (or none) and a lock that takes turns, as the real one. */
function browser(endpoint: string | null) {
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      getRegistration: async () => ({
        pushManager: {
          getSubscription: async () => (endpoint ? { endpoint, unsubscribe: drop } : null),
        },
      }),
    },
  });
}

/** One page opened by an account. */
async function open(account: string) {
  await act(async () => root.unmount());
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(<PushOwner account={account} releaseAction={release} />));
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let last: Promise<unknown> = Promise.resolve();
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: (_name: string, work: () => Promise<unknown>) => (last = last.then(work, work)),
    },
  });
  sessionStorage.clear();
  release.mockReset();
  drop.mockReset().mockResolvedValue(true);
  root = createRoot(document.createElement('div'));
});
afterEach(async () => {
  await act(async () => root.unmount());
});

describe('whose the browser’s subscription is', () => {
  it('drops the one another account left, and asks for this one', async () => {
    browser(ENDPOINT);
    release.mockResolvedValue({ released: true });
    await open('b');
    expect(release).toHaveBeenCalledWith(ENDPOINT);
    expect(drop).toHaveBeenCalledTimes(1);
  });

  it('keeps one’s own, and asks once a visit, not on every page', async () => {
    browser(ENDPOINT);
    release.mockResolvedValue({ released: false });
    await open('a');
    await open('a');
    await open('a');
    expect(release).toHaveBeenCalledTimes(1);
    expect(drop).not.toHaveBeenCalled();
    // Somebody else in the same tab is asked about again, and so is a new subscription.
    await open('b');
    expect(release).toHaveBeenCalledTimes(2);
    browser(`${ENDPOINT}-2`);
    await open('b');
    expect(release).toHaveBeenCalledTimes(3);
  });

  it('drops nothing when it could not be told, and asks again on the next page', async () => {
    browser(ENDPOINT);
    release.mockResolvedValueOnce({ released: null }).mockRejectedValueOnce(new Error('offline'));
    await open('a');
    await open('a');
    release.mockResolvedValue({ released: false });
    await open('a');
    expect(release).toHaveBeenCalledTimes(3);
    expect(drop).not.toHaveBeenCalled();
  });

  it('asks nothing in a browser with no subscription', async () => {
    browser(null);
    await open('a');
    expect(release).not.toHaveBeenCalled();
  });

  it('waits for a switch being turned on in the same browser, so it finds that device stored', async () => {
    browser(ENDPOINT);
    let stored = false;
    release.mockImplementation(async () => ({ released: !stored }));
    const turningOn = withPushLock(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      stored = true;
    });
    await open('b');
    await act(async () => {
      await turningOn;
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    expect(release).toHaveBeenCalledTimes(1);
    expect(drop).not.toHaveBeenCalled();
  });
});
