import { beforeEach, describe, expect, it, vi } from 'vitest';

const sent = vi.hoisted(() => ({
  calls: [] as { path: string; options: Record<string, unknown> }[],
  answer: undefined as unknown,
  handler: null as null | ((path: string, options: Record<string, unknown>) => unknown),
  cookieToken: 'test-access-token' as string | undefined,
}));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: () => (sent.cookieToken ? { value: sent.cookieToken } : undefined),
  }),
  headers: async () => new Headers({ 'x-forwarded-for': '203.0.113.5' }),
}));
vi.mock('./client', () => ({
  apiFetch: async (path: string, options: Record<string, unknown> = {}) => {
    sent.calls.push({ path, options });
    return sent.handler ? sent.handler(path, options) : sent.answer;
  },
}));

import {
  blockFlashAuthor,
  blockFlashViewer,
  deleteFlash,
  fetchFlashImage,
  getClosedFlash,
  getFlashTray,
  listFlashViewers,
  listFlashViewersPage,
  listMyFlashes,
  listMyNotices,
  openFlash,
  publishFlash,
  reactToFlash,
  replyToFlash,
  reportFlash,
  submitSwipeAppeal,
  unreactToFlash,
} from './swipe-social';

const ID = '0b1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5b';

beforeEach(() => {
  sent.calls = [];
  sent.answer = undefined;
  sent.handler = null;
  sent.cookieToken = 'test-access-token';
});

describe('the calls of Flash to the API', () => {
  it('all forward the visitor’s address and carry the session: the API limits per visitor', async () => {
    sent.answer = { items: [], total: 0, totalPages: 1 };
    await publishFlash(new File(['x'], 'a.jpg'), { viewMode: 'WINDOW', audience: 'DECK' });
    await listMyFlashes();
    await getFlashTray();
    await getClosedFlash(ID);
    await openFlash(ID);
    await reactToFlash(ID, 'HEART');
    await unreactToFlash(ID);
    await reportFlash({ flashId: ID, reason: 'SPAM' });
    await blockFlashAuthor(ID);
    await replyToFlash(ID, ID, 'hi');
    await listFlashViewers(ID);
    await deleteFlash(ID);
    await blockFlashViewer(ID, 'abcdef0123456789abcdef01');
    await listMyNotices();
    await submitSwipeAppeal(ID, 'Please review this notice');
    expect(sent.calls).toHaveLength(15);
    for (const { path, options } of sent.calls) {
      expect(options.forwardClientIp, path).toBe(true);
      expect(options.auth, path).toBe('required');
    }
  });

  it('publishes a multipart form with the file, no tick, the mode and the audience', async () => {
    await publishFlash(new File(['x'], 'a.jpg'), { viewMode: 'ONCE', audience: 'MATCHES' });
    const { path, options } = sent.calls[0]!;
    expect(path).toBe('/swipe/flashes');
    expect(options.method).toBe('POST');
    const form = options.body as FormData;
    expect(form.get('file')).toBeInstanceOf(File);
    expect(form.has('consent')).toBe(false);
    expect(form.has('ackScreenshots')).toBe(false);
    expect(form.get('viewMode')).toBe('ONCE');
    expect(form.get('audience')).toBe('MATCHES');
  });

  it('sends the crop with the Flash only when there is one', async () => {
    await publishFlash(new File(['x'], 'a.jpg'), { viewMode: 'ONCE', audience: 'MATCHES' });
    expect((sent.calls[0]!.options.body as FormData).has('crop')).toBe(false);
    const crop = '{"x":0.1,"y":0,"w":0.5625,"h":1}';
    await publishFlash(new File(['x'], 'a.jpg'), { viewMode: 'ONCE', audience: 'MATCHES' }, crop);
    expect((sent.calls[1]!.options.body as FormData).get('crop')).toBe(crop);
  });

  it('reads my Flashes from the route that is never off', async () => {
    sent.answer = { items: [{ id: ID }] };
    expect(await listMyFlashes()).toEqual([{ id: ID }]);
    expect(sent.calls[0]!.path).toBe('/swipe/flashes/mine');
  });

  it('asks for the most people of a list that one page holds, and keeps only what it shows', async () => {
    sent.answer = { items: [{ ref: 'r' }], total: 1, page: 1, pageSize: 100, totalPages: 1 };
    expect(await listFlashViewers(ID)).toEqual({ items: [{ ref: 'r' }], total: 1, pages: 1 });
    expect(sent.calls[0]!.path).toBe(`/swipe/flashes/${ID}/viewers`);
    expect(sent.calls[0]!.options.query).toEqual({ page: 1, pageSize: 100 });
  });

  it('asks for the page size it is given: the activity sheet reads 20 at a time', async () => {
    sent.answer = { items: [], total: 0, page: 1, pageSize: 20, totalPages: 1 };
    await listFlashViewers(ID, 1, 20);
    expect(sent.calls[0]!.options.query).toEqual({ page: 1, pageSize: 20 });
  });

  it('reads exactly one page of the sheet, never the pages before it', async () => {
    sent.answer = { items: [{ ref: 'r' }], total: 45, page: 3, pageSize: 20, totalPages: 3 };
    expect(await listFlashViewersPage(ID, 3, 20)).toEqual({
      items: [{ ref: 'r' }],
      total: 45,
      totalPages: 3,
    });
    expect(sent.calls).toHaveLength(1);
    expect(sent.calls[0]!.options.query).toEqual({ page: 3, pageSize: 20 });
  });

  it('reads further pages up to totalPages and deduplicates people who shifted between snapshots', async () => {
    sent.handler = (_path, options) => {
      const page = (options.query as { page: number }).page;
      if (page === 1) {
        return {
          items: [
            { ref: 'a', nickname: 'ana', reaction: null },
            { ref: 'b', nickname: 'bea', reaction: null },
          ],
          total: 3,
          totalPages: 2,
        };
      }
      return {
        items: [
          { ref: 'b', nickname: 'bea', reaction: null },
          { ref: 'c', nickname: 'car', reaction: 'HEART' },
        ],
        total: 3,
        totalPages: 2,
      };
    };
    const result = await listFlashViewers(ID, 5);
    expect(sent.calls.map((c) => (c.options.query as { page: number }).page)).toEqual([1, 2]);
    expect(result).toEqual({
      items: [
        { ref: 'a', nickname: 'ana', reaction: null },
        { ref: 'b', nickname: 'bea', reaction: null },
        { ref: 'c', nickname: 'car', reaction: 'HEART' },
      ],
      total: 3,
      pages: 2,
    });
  });

  it('ends a Flash by its id and blocks a person by the Flash and their reference only', async () => {
    await deleteFlash(ID);
    await blockFlashViewer(ID, 'abcdef0123456789abcdef01');
    expect(sent.calls[0]).toMatchObject({
      path: `/swipe/flashes/${ID}`,
      options: { method: 'DELETE' },
    });
    expect(sent.calls[1]).toMatchObject({
      path: '/swipe/people/block',
      options: { method: 'POST', body: { flashId: ID, viewerRef: 'abcdef0123456789abcdef01' } },
    });
  });

  it('fetchFlashImage with requireWebp passes a webp on and answers 502 for anything else', async () => {
    const answer = (type: string | null) =>
      new Response(new Uint8Array([1]), {
        status: 200,
        headers: type ? { 'Content-Type': type } : {},
      });
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(answer('image/webp'))
      .mockResolvedValueOnce(answer('text/html'))
      .mockResolvedValueOnce(answer(null));
    try {
      const ok = await fetchFlashImage('/swipe/flashes/x/file', { requireWebp: true });
      expect(ok.status).toBe(200);
      for (const _ of [1, 2]) {
        const bad = await fetchFlashImage('/swipe/flashes/x/file', { requireWebp: true });
        expect(bad.status).toBe(502);
        expect(bad.headers.get('Cache-Control')).toBe('no-store, private');
      }
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('fetchFlashImage sends strict no-store, no-referrer, nosniff and noindex headers on 401 and 200', async () => {
    sent.cookieToken = undefined;
    const unauth = await fetchFlashImage('/swipe/flash-files/tok');
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get('Cache-Control')).toBe('no-store, private');
    expect(unauth.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(unauth.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(unauth.headers.get('X-Robots-Tag')).toBe('noindex');

    sent.cookieToken = 'valid-token';
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    try {
      const ok = await fetchFlashImage('/swipe/flash-files/tok');
      expect(ok.status).toBe(200);
      expect(ok.headers.get('Content-Type')).toBe('image/webp');
      expect(ok.headers.get('Cache-Control')).toBe('no-store, private');
      expect(ok.headers.get('Referrer-Policy')).toBe('no-referrer');
      expect(ok.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(ok.headers.get('X-Robots-Tag')).toBe('noindex');
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
