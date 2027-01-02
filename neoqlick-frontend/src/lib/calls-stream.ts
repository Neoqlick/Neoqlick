import 'server-only';
import { NextResponse } from 'next/server';
import { openCallStream } from '@/lib/api/calls';
import type { CallApp } from '@/lib/calls';

/** The stream is closed after this long so the proxy refreshes the session and the page reconnects. */
export const STREAM_MAX_MS = 10 * 60_000;

/** The refusals passed through: not signed in, not allowed in the app, too many streams. */
const PASSED = [401, 403, 429];

/** What the stream says to the browser: never stored, never transformed, never buffered by Nginx. */
export const STREAM_HEADERS = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'private, no-store, no-transform',
  'X-Accel-Buffering': 'no',
};

const PRIVATE = { 'Cache-Control': 'private, no-store' };

/**
 * The call events of one app as a route handler: the API's server-sent stream passed on to the
 * browser (a BFF: the browser never calls the API). The app is the route's own folder, never a
 * parameter, and the request is read for nothing but its abort. The API writes a comment line every
 * 25 seconds, which goes down as it comes. The stream ends after ten minutes, and when either side
 * goes away the other is closed.
 */
export function callEventsRoute(app: CallApp, maxMs = STREAM_MAX_MS) {
  return async function GET(request: Request): Promise<Response> {
    const upstreamAbort = new AbortController();
    const stop = () => upstreamAbort.abort();
    request.signal.addEventListener('abort', stop, { once: true });

    let upstream: Response;
    try {
      upstream = await openCallStream(app, upstreamAbort.signal);
    } catch {
      request.signal.removeEventListener('abort', stop);
      return NextResponse.json({ error: 'unavailable' }, { status: 502, headers: PRIVATE });
    }
    if (!upstream.ok || !upstream.body) {
      request.signal.removeEventListener('abort', stop);
      void upstream.body?.cancel().catch(() => undefined);
      const status = PASSED.includes(upstream.status) ? upstream.status : 502;
      return NextResponse.json({ error: 'unavailable' }, { status, headers: PRIVATE });
    }

    const reader = upstream.body.getReader();
    const timer = setTimeout(stop, maxMs);
    const finish = () => {
      clearTimeout(timer);
      request.signal.removeEventListener('abort', stop);
    };
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            finish();
            controller.close();
          } else {
            controller.enqueue(value);
          }
        } catch {
          // The API closed, the ten minutes are up or the browser left: the stream ends here.
          finish();
          try {
            controller.close();
          } catch {
            // Already closed by the browser's cancel.
          }
        }
      },
      cancel() {
        finish();
        stop();
      },
    });
    return new Response(body, { status: 200, headers: STREAM_HEADERS });
  };
}
