import { beforeEach, describe, expect, it, vi } from 'vitest';

const open = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api/calls', () => ({ openCallStream: open }));

import { callEventsRoute, STREAM_HEADERS } from './calls-stream';

const request = () => new Request('http://x/en/api/calls/events');

/** A stream the test writes to and closes. */
function source() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  return { body, push: (text: string) => controller.enqueue(new TextEncoder().encode(text)) };
}

beforeEach(() => vi.clearAllMocks());

describe('the event stream route', () => {
  it('passes the API stream on as it comes, for this app only, never cached', async () => {
    const api = source();
    open.mockResolvedValue(new Response(api.body, { status: 200 }));
    const response = await callEventsRoute('swipe')(request());
    expect(open).toHaveBeenCalledWith('swipe', expect.any(AbortSignal));
    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toMatchObject(
      Object.fromEntries(Object.entries(STREAM_HEADERS).map(([k, v]) => [k.toLowerCase(), v])),
    );
    expect(response.headers.get('cache-control')).toContain('no-store');
    const reader = response.body!.getReader();
    api.push('event: call.snapshot\ndata: {"call":null}\n\n');
    const { value } = await reader.read();
    expect(new TextDecoder().decode(value)).toContain('call.snapshot');
    await reader.cancel();
  });

  it.each([401, 403, 429])('passes a %s on, so the page knows why', async (status) => {
    open.mockResolvedValue(new Response('no', { status }));
    expect((await callEventsRoute('cruising')(request())).status).toBe(status);
  });

  it('says 502 for any other failure, and when the API is not there', async () => {
    open.mockResolvedValue(new Response('boom', { status: 500 }));
    expect((await callEventsRoute('swipe')(request())).status).toBe(502);
    open.mockRejectedValue(new Error('down'));
    const response = await callEventsRoute('swipe')(request());
    expect(response.status).toBe(502);
    expect(response.headers.get('cache-control')).toContain('no-store');
  });

  it('closes the API stream when the browser goes away', async () => {
    const api = source();
    let aborted = false;
    open.mockImplementation((_app: string, signal: AbortSignal) => {
      signal.addEventListener('abort', () => (aborted = true));
      return Promise.resolve(new Response(api.body, { status: 200 }));
    });
    const browser = new AbortController();
    await callEventsRoute('swipe')(
      new Request('http://x/en/api/calls/events', { signal: browser.signal }),
    );
    browser.abort();
    expect(aborted).toBe(true);
  });

  it('ends after its time, so the session is refreshed by the next request', async () => {
    vi.useFakeTimers();
    try {
      const api = source();
      let aborted = false;
      open.mockImplementation((_app: string, signal: AbortSignal) => {
        signal.addEventListener('abort', () => (aborted = true));
        return Promise.resolve(new Response(api.body, { status: 200 }));
      });
      await callEventsRoute('swipe', 1000)(request());
      vi.advanceTimersByTime(1001);
      expect(aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
