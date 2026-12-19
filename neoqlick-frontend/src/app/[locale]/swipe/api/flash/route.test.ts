import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ cookie: undefined as string | undefined }));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === 'cq_at' && state.cookie ? { name, value: state.cookie } : undefined,
  }),
}));

import { POST, dynamic } from './route';

const HOST = 'swipe.neoqlick.com';
const call = (headers: Record<string, string> = {}) =>
  POST(
    new Request(`https://${HOST}/es/swipe/api/flash`, {
      method: 'POST',
      headers: {
        host: HOST,
        origin: `https://${HOST}`,
        'content-type': 'multipart/form-data; boundary=x',
        'content-length': '3',
        'x-real-ip': '9.9.9.9',
        ...headers,
      },
      body: 'abc',
    }),
  );

describe('the upload route of Flash', () => {
  beforeEach(() => {
    state.cookie = undefined;
    vi.restoreAllMocks();
  });

  it('is never cached by Next and has only a POST', async () => {
    const routeModule = await import('./route');
    expect(dynamic).toBe('force-dynamic');
    expect(Object.keys(routeModule).filter((key) => /^[A-Z]+$/.test(key))).toEqual(['POST']);
  });

  it('is a 401 with no session cookie, and the API is not called', async () => {
    const fetched = vi.spyOn(globalThis, 'fetch');
    const response = await call();
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ code: 'UNAUTHORIZED' });
    expect(fetched).not.toHaveBeenCalled();
  });

  it('sends the cookie’s token as a bearer, with the visitor’s address, and nothing else of the browser’s', async () => {
    state.cookie = 'access-token';
    const fetched = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json({ id: 'f1' }, { status: 201 }));
    const response = await call({ cookie: 'cq_rt=secret; cq_at=access-token' });
    expect(response.status).toBe(201);
    const [url, init] = fetched.mock.calls[0]!;
    expect(String(url)).toMatch(/\/swipe\/flashes$/);
    const headers = init!.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer access-token');
    expect(headers['X-Forwarded-For']).toBe('9.9.9.9');
    // The refresh token and the cookies never go to the API.
    expect(JSON.stringify(headers)).not.toContain('secret');
    expect(Object.keys(headers).map((key) => key.toLowerCase())).not.toContain('cookie');
  });

  it('checks the origin before it looks at the session', async () => {
    const response = await call({ origin: 'https://evil.test' });
    expect(response.status).toBe(403);
  });
});
