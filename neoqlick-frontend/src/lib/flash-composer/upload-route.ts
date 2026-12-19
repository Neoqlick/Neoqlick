import { sameOrigin } from '@/lib/cruising-media';
import { BODY_MAX_BYTES } from './limits';

/** The call to the API gets this long (Nginx waits 300 s in front of us). */
export const API_TIMEOUT_MS = 60_000;

const NO_STORE = { 'Cache-Control': 'no-store' };

const answer = (status: number, body: unknown, extra: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { ...NO_STORE, ...extra } });

/** The request comes from a page of this site: `Origin` is required and must be this host. */
export function fromThisSite(headers: Headers): boolean {
  const host = headers.get('x-forwarded-host')?.split(',')[0]?.trim() || headers.get('host');
  const origin = headers.get('origin');
  if (!origin || !host) return false;
  if (!sameOrigin(origin, host)) return false;
  const site = headers.get('sec-fetch-site');
  return !site || site === 'same-origin';
}

type Deps = {
  token: string | undefined;
  apiUrl: string;
  /** The headers that say who the visitor is (their address, their browser). */
  forwarded: Record<string, string>;
  send?: typeof fetch;
};

/**
 * The upload of a Flash (`POST /swipe/flashes`), streamed to the API as it arrives. The browser calls
 * this route on its own host; the API is never reached from the browser and the token never leaves
 * the server. Answers `{ id, ... }` or `{ code, detail, retryAfter }` with the API's status.
 */
export async function handleFlashUpload(request: Request, deps: Deps): Promise<Response> {
  if (!fromThisSite(request.headers)) return answer(403, { code: 'FORBIDDEN' });
  if (!(request.headers.get('content-type') ?? '').startsWith('multipart/form-data')) {
    return answer(400, { code: 'NOT_MULTIPART' });
  }
  const length = Number(request.headers.get('content-length'));
  if (!request.headers.get('content-length') || !Number.isInteger(length) || length < 0) {
    return answer(411, { code: 'LENGTH_REQUIRED' });
  }
  if (length > BODY_MAX_BYTES) return answer(413, { code: 'TOO_LARGE' });
  if (!deps.token) return answer(401, { code: 'UNAUTHORIZED' });
  let upstream: Response;
  try {
    upstream = await (deps.send ?? fetch)(`${deps.apiUrl}/swipe/flashes`, {
      method: 'POST',
      headers: {
        ...deps.forwarded,
        Authorization: `Bearer ${deps.token}`,
        'Content-Type': request.headers.get('content-type') as string,
        'Content-Length': String(length),
      },
      body: request.body,
      // Node's fetch needs this to send a stream.
      duplex: 'half',
      cache: 'no-store',
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    } as RequestInit & { duplex: 'half' });
  } catch {
    return answer(502, { code: 'UNAVAILABLE' });
  }
  const text = await upstream.text().catch(() => '');
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return answer(502, { code: 'UNAVAILABLE' });
  }
  const body = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
  if (upstream.ok) return answer(upstream.status, body);
  const wait = Number(upstream.headers.get('retry-after'));
  const retryAfter =
    Number.isFinite(wait) && wait > 0 ? Math.min(60, Math.max(1, Math.ceil(wait))) : undefined;
  return answer(
    upstream.status,
    {
      code: typeof body.code === 'string' ? body.code : undefined,
      detail: typeof body.detail === 'string' ? body.detail : undefined,
      ...(retryAfter ? { retryAfter } : {}),
    },
    retryAfter ? { 'Retry-After': String(retryAfter) } : {},
  );
}
