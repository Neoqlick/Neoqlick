// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BELL_POLL_MS } from '@/lib/notifications';
import { BUSY_ATTRIBUTE } from './busy';
import { refreshCounts, subscribeCounts } from './counts-feed';

let fetchMock: ReturnType<typeof vi.fn>;
const body = { app: 2, total: 2, apps: { CRUISING: 0, SWIPE: 2, VIDEOCHAT: 0 } };

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => body });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.documentElement.removeAttribute(BUSY_ATTRIBUTE);
});

describe('the counts feed the bell and the switcher share', () => {
  it('answers every listener with one request, however many ask at once', async () => {
    const bell = vi.fn();
    const switcher = vi.fn();
    const stops = [
      subscribeCounts('/en/api/notifications', bell),
      subscribeCounts('/en/api/notifications', switcher),
    ];
    refreshCounts('/en/api/notifications');
    refreshCounts('/en/api/notifications');
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0]).toBe('/en/api/notifications');
    expect(bell).toHaveBeenCalledWith(body);
    expect(switcher).toHaveBeenCalledWith(body);
    for (const stop of stops) stop();
  });

  it('asks once a minute for both, and stops when the last one leaves', async () => {
    const stopBell = subscribeCounts('/en/api/notifications', vi.fn());
    const stopSwitcher = subscribeCounts('/en/api/notifications', vi.fn());
    await vi.advanceTimersByTimeAsync(BELL_POLL_MS);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    stopBell();
    await vi.advanceTimersByTimeAsync(BELL_POLL_MS);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    stopSwitcher();
    await vi.advanceTimersByTimeAsync(BELL_POLL_MS * 3);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps each route handler apart', async () => {
    const stopA = subscribeCounts('/en/api/notifications', vi.fn());
    const stopB = subscribeCounts('/en/account/api/notifications', vi.fn());
    refreshCounts('/en/api/notifications');
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    stopA();
    stopB();
  });

  it('does not ask while the tab is hidden or a call or a Live is on', async () => {
    const stop = subscribeCounts('/en/api/notifications', vi.fn());
    document.documentElement.setAttribute(BUSY_ATTRIBUTE, '1');
    refreshCounts('/en/api/notifications');
    document.documentElement.removeAttribute(BUSY_ATTRIBUTE);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    refreshCounts('/en/api/notifications');
    await vi.advanceTimersByTimeAsync(BELL_POLL_MS);
    expect(fetchMock).not.toHaveBeenCalled();
    stop();
  });

  it('tells nobody when the route handler fails or the network is down, and asks again later', async () => {
    const listener = vi.fn();
    const stop = subscribeCounts('/en/api/notifications', listener);
    fetchMock.mockResolvedValueOnce({ ok: false, json: async () => ({}) });
    refreshCounts('/en/api/notifications');
    await vi.advanceTimersByTimeAsync(0);
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    refreshCounts('/en/api/notifications');
    await vi.advanceTimersByTimeAsync(0);
    expect(listener).not.toHaveBeenCalled();
    refreshCounts('/en/api/notifications');
    await vi.advanceTimersByTimeAsync(0);
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
  });

  it('gives up on a request that never answers and asks again next time', async () => {
    const hung = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(hung.signal);
    fetchMock.mockImplementationOnce(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) =>
          init.signal!.addEventListener('abort', () => reject(new Error('timeout'))),
        ),
    );
    const listener = vi.fn();
    const stop = subscribeCounts('/en/api/notifications', listener);
    refreshCounts('/en/api/notifications');
    refreshCounts('/en/api/notifications');
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(timeout).toHaveBeenCalledWith(15_000);
    hung.abort();
    await vi.advanceTimersByTimeAsync(0);
    refreshCounts('/en/api/notifications');
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
  });

  it('asks for nothing nobody listens to', async () => {
    refreshCounts('/en/api/notifications');
    await vi.advanceTimersByTimeAsync(BELL_POLL_MS);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
