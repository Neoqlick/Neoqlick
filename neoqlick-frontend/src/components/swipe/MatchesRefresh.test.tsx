// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

import { LIST_BESIDE, MatchesRefresh } from './MatchesRefresh';

/** A `matchMedia` whose answer the test changes, telling the listeners. */
function media(initial: boolean) {
  let matches = initial;
  const listeners = new Set<() => void>();
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query: string) =>
      ({
        get matches() {
          return query === LIST_BESIDE && matches;
        },
        addEventListener: (_: string, listener: () => void) => listeners.add(listener),
        removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
      }) as unknown as MediaQueryList,
  );
  return {
    set(next: boolean) {
      matches = next;
      for (const listener of listeners) listener();
    },
    listeners,
  };
}

let root: Root;
let host: HTMLElement;

beforeEach(() => {
  vi.useFakeTimers();
  refresh.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const mount = () => act(async () => root.render(<MatchesRefresh />));
const tick = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));

describe('MatchesRefresh', () => {
  it('asks for the list every 30 s where the list is on screen', async () => {
    media(true);
    await mount();
    await tick(29_000);
    expect(refresh).not.toHaveBeenCalled();
    await tick(1_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    await tick(30_000);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('does nothing on a phone, where the list is not on screen', async () => {
    media(false);
    await mount();
    await tick(120_000);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('starts and stops with the window crossing 64rem, and leaves nothing behind', async () => {
    const wide = media(false);
    await mount();
    await tick(60_000);
    expect(refresh).not.toHaveBeenCalled();
    await act(async () => wide.set(true));
    await tick(30_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    await act(async () => wide.set(false));
    await tick(120_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    await act(async () => root.unmount());
    expect(wide.listeners.size).toBe(0);
    root = createRoot(host);
  });
});
