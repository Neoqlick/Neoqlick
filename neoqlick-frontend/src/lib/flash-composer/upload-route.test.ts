import { describe, expect, it } from 'vitest';
import { handleFlashUpload } from './upload-route';

const HOST = 'swipe.neoqlick.com';

function request(headers: Record<string, string | undefined> = {}) {
  const all: Record<string, string> = {
    host: HOST,
    origin: `https://${HOST}`,
    'content-type': 'multipart/form-data; boundary=x',
    'content-length': '5000',
    'sec-fetch-site': 'same-origin',
  };
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) delete all[key];
    else all[key] = value;
  }
  return new Request(`https://${HOST}/es/swipe/api/flash`, {
    method: 'POST',
    headers: all,
    body: 'x',
  });
}

function deps(upstream?: Response | Error) {
  const calls: { url: string; init: RequestInit & { duplex?: string } }[] = [];
  return {
    calls,
    deps: {
      token: 'at-1',
      apiUrl: 'http://api.test/v1',
      forwarded: { 'X-Forwarded-For': '1.2.3.4' },
      send: (async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        if (upstream instanceof Error) throw upstream;
        return upstream ?? Response.json({ id: 'f1' }, { status: 201 });
      }) as unknown as typeof fetch,
    },
  };
}

describe('the upload route', () => {
  it('streams the body to the API with the session as a bearer and the visitor’s address', async () => {
    const { calls, deps: d } = deps();
    const response = await handleFlashUpload(request(), d);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ id: 'f1' });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('http://api.test/v1/swipe/flashes');
    expect(calls[0]!.init.duplex).toBe('half');
    expect(calls[0]!.init.headers).toMatchObject({
      Authorization: 'Bearer at-1',
      'X-Forwarded-For': '1.2.3.4',
      'Content-Length': '5000',
      'Content-Type': 'multipart/form-data; boundary=x',
    });
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });

  it.each([
    ['another site’s page', { origin: 'https://evil.test' }],
    ['no Origin', { origin: undefined }],
    ['a cross-site fetch', { 'sec-fetch-site': 'cross-site' }],
    ['an origin that is not a URL', { origin: 'null' }],
  ])('refuses %s with 403 and sends nothing', async (_name, headers) => {
    const { calls, deps: d } = deps();
    expect((await handleFlashUpload(request(headers), d)).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it('accepts the host from X-Forwarded-Host behind Nginx', async () => {
    const { deps: d } = deps();
    const response = await handleFlashUpload(
      request({ host: '127.0.0.1:3030', 'x-forwarded-host': HOST }),
      d,
    );
    expect(response.status).toBe(201);
  });

  it('wants multipart, a length, and at most 12,000,000 bytes', async () => {
    const { calls, deps: d } = deps();
    expect(
      (await handleFlashUpload(request({ 'content-type': 'application/json' }), d)).status,
    ).toBe(400);
    expect((await handleFlashUpload(request({ 'content-length': undefined }), d)).status).toBe(411);
    expect((await handleFlashUpload(request({ 'content-length': 'abc' }), d)).status).toBe(411);
    expect((await handleFlashUpload(request({ 'content-length': '12000001' }), d)).status).toBe(
      413,
    );
    expect((await handleFlashUpload(request({ 'content-length': '12000000' }), d)).status).toBe(
      201,
    );
    expect(calls).toHaveLength(1);
  });

  it('answers 401 with no session and calls nothing', async () => {
    const { calls, deps: d } = deps();
    expect((await handleFlashUpload(request(), { ...d, token: undefined })).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it('gives the API’s code and the wait, never its English, and copies Retry-After', async () => {
    const { deps: d } = deps(
      Response.json(
        { code: 'FLASH_BUSY', detail: 'Busy', message: 'English' },
        { status: 503, headers: { 'Retry-After': '5' } },
      ),
    );
    const response = await handleFlashUpload(request(), d);
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('5');
    expect(await response.json()).toEqual({ code: 'FLASH_BUSY', detail: 'Busy', retryAfter: 5 });
  });

  it('caps a huge Retry-After and passes a 401 of the API on', async () => {
    const { deps: d } = deps(
      Response.json({}, { status: 401, headers: { 'Retry-After': '9999' } }),
    );
    const response = await handleFlashUpload(request(), d);
    expect(response.status).toBe(401);
    expect((await response.json()).retryAfter).toBe(60);
  });

  it('is a 502 when the API cannot be reached or answers what is not JSON', async () => {
    expect((await handleFlashUpload(request(), deps(new Error('down')).deps)).status).toBe(502);
    expect(
      (await handleFlashUpload(request(), deps(new Response('<html>', { status: 200 })).deps))
        .status,
    ).toBe(502);
  });
});
