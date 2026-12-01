import { beforeEach, describe, expect, it, vi } from 'vitest';

const sent = vi.hoisted(() => ({
  calls: [] as { path: string; options: Record<string, unknown> }[],
  answer: undefined as unknown,
  handler: null as null | ((path: string, options: Record<string, unknown>) => unknown),
}));
vi.mock('./client', () => ({
  apiFetch: async (path: string, options: Record<string, unknown> = {}) => {
    sent.calls.push({ path, options });
    return sent.handler ? sent.handler(path, options) : sent.answer;
  },
}));

import {
  blockFlashViewer,
  deleteFlash,
  listFlashViewers,
  listMyFlashes,
  publishFlash,
} from './swipe-social';

const ID = '0b1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5b';

beforeEach(() => {
  sent.calls = [];
  sent.answer = undefined;
  sent.handler = null;
});

describe('the calls of Flash to the API', () => {
  it('all forward the visitor’s address and carry the session: the API limits per visitor', async () => {
    sent.answer = { items: [], total: 0, totalPages: 1 };
    await publishFlash(new File(['x'], 'a.jpg'), { viewMode: 'WINDOW', audience: 'DECK' });
    await listMyFlashes();
    await listFlashViewers(ID);
    await deleteFlash(ID);
    await blockFlashViewer(ID, 'abcdef0123456789abcdef01');
    expect(sent.calls).toHaveLength(5);
    for (const { path, options } of sent.calls) {
      expect(options.forwardClientIp, path).toBe(true);
      expect(options.auth, path).toBe('required');
    }
  });

  it('publishes a multipart form with the file, the two ticks, the mode and the audience', async () => {
    await publishFlash(new File(['x'], 'a.jpg'), { viewMode: 'ONCE', audience: 'MATCHES' });
    const { path, options } = sent.calls[0]!;
    expect(path).toBe('/swipe/flashes');
    expect(options.method).toBe('POST');
    const form = options.body as FormData;
    expect(form.get('file')).toBeInstanceOf(File);
    expect(form.get('consent')).toBe('true');
    expect(form.get('ackScreenshots')).toBe('true');
    expect(form.get('viewMode')).toBe('ONCE');
    expect(form.get('audience')).toBe('MATCHES');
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
});
