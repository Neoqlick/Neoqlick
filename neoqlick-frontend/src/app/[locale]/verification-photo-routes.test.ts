import { beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ token: 'tok' as string | undefined }));
vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: () => (session.token ? { value: session.token } : undefined),
  }),
  headers: async () => new Headers({ 'x-forwarded-for': '203.0.113.5' }),
}));

import * as adminAdult from './admin/adult/verification/[userId]/route';
import * as adminCruising from './admin/cruising/media/[kind]/[id]/route';
import * as adminSwipe from './admin/swipe/img/[kind]/[id]/route';
import * as adminVideochat from './admin/videochat/verification/[userId]/route';
import * as cruising from './cruising/verification-photo/route';
import * as swipeOwn from './swipe/img/verification/route';
import * as videochat from './videochat/verification-photo/route';

const ID = '0b1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5b';
const call = <T extends object>(params: T) => ({ params: Promise.resolve(params) });
const request = new Request('http://x.test/');

/** Every way a browser can open a verification photo, with the API path each one reads. */
const ROUTES: Array<[string, () => Promise<Response>, string, { dynamic: string }]> = [
  ['own photo in Swipe', () => swipeOwn.GET(), '/adult/verification/file', swipeOwn],
  ['own photo in Cruising', () => cruising.GET(), '/adult/verification/file', cruising],
  ['own photo in Videochat', () => videochat.GET(), '/adult/verification/file', videochat],
  [
    'the team, from the Adult page',
    () => adminAdult.GET(request, call({ userId: ID })),
    `/admin/adult/verifications/${ID}/file`,
    adminAdult,
  ],
  [
    'the team, from the Videochat tab',
    () => adminVideochat.GET(request, call({ userId: ID })),
    `/admin/videochat/verifications/${ID}/file`,
    adminVideochat,
  ],
  [
    'the team, from the Swipe tab',
    () => adminSwipe.GET(request, call({ kind: 'verification', id: ID })),
    `/admin/adult/verifications/${ID}/file`,
    adminSwipe,
  ],
  [
    'the team, from the Cruising tab',
    () => adminCruising.GET(request, call({ kind: 'verification', id: ID })),
    `/admin/adult/verifications/${ID}/file`,
    adminCruising,
  ],
];

let fetched: Array<{ url: string; init: RequestInit }> = [];

beforeEach(() => {
  session.token = 'tok';
  fetched = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    fetched.push({ url, init });
    return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
  });
});

describe.each(ROUTES)('the verification photo, %s', (_name, get, apiPath, module) => {
  it('is never prerendered or cached by Next', () => {
    expect(module.dynamic).toBe('force-dynamic');
  });

  it('reads the API path with no fetch cache and answers private and no-store', async () => {
    const response = await get();
    expect(response.status).toBe(200);
    expect(fetched).toHaveLength(1);
    expect(fetched[0]!.url.endsWith(apiPath)).toBe(true);
    expect(fetched[0]!.init.cache).toBe('no-store');
    expect(response.headers.get('Cache-Control')).toBe('no-store, private');
    expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(response.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect((fetched[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
  });

  it('is refused with no request to the API when nobody is signed in', async () => {
    session.token = undefined;
    const response = await get();
    expect(response.status).toBe(401);
    expect(fetched).toHaveLength(0);
    expect(response.headers.get('Cache-Control')).toBe('no-store, private');
  });

  it('passes on the refusal of the API with the same headers (a member who is not an admin)', async () => {
    vi.stubGlobal('fetch', async () => new Response(null, { status: 403 }));
    const response = await get();
    expect(response.status).toBe(403);
    expect(response.headers.get('Cache-Control')).toBe('no-store, private');
  });
});

describe('the admin routes check the id before asking', () => {
  it.each([
    ['Adult', () => adminAdult.GET(request, call({ userId: 'x' }))],
    ['Videochat', () => adminVideochat.GET(request, call({ userId: 'x' }))],
    ['Swipe', () => adminSwipe.GET(request, call({ kind: 'verification', id: 'x' }))],
    ['Cruising', () => adminCruising.GET(request, call({ kind: 'verification', id: 'x' }))],
  ])('%s', async (_name, get) => {
    expect((await get()).status).toBe(404);
    expect(fetched).toHaveLength(0);
  });
});
