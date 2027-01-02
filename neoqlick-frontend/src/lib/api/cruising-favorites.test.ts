import { beforeEach, describe, expect, it, vi } from 'vitest';

const sent = vi.hoisted(() => ({
  paths: [] as string[],
  pages: new Map<string, { items: { spot: { id: string } }[]; nextCursor?: string | null }>(),
}));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => ({ value: 'token' }) }),
  headers: async () => new Headers(),
}));
vi.mock('./client', () => ({
  apiFetch: async (path: string) => {
    sent.paths.push(path);
    const page = sent.pages.get(path);
    if (!page) throw new Error(`no page for ${path}`);
    return page;
  },
}));

import { isCruisingFavorite, listCruisingFavoritesPage } from './cruising';

const spots = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => ({ spot: { id: `spot-${from + index}` } }));

beforeEach(() => {
  sent.paths.length = 0;
  sent.pages.clear();
});

describe('favourites with no highest number', () => {
  it('asks for a page after a cursor, encoded, and hands the next cursor on', async () => {
    sent.pages.set('/cruising/favorites?after=a%3Ab_c', {
      items: spots(0, 2) as never,
      nextCursor: 'z',
    });
    const page = await listCruisingFavoritesPage('a:b_c');
    expect(page.nextCursor).toBe('z');
    expect(page.items).toHaveLength(2);
  });

  it('reads an answer without a cursor (an older API) as the last page', async () => {
    sent.pages.set('/cruising/favorites', { items: spots(0, 3) as never });
    expect((await listCruisingFavoritesPage()).nextCursor).toBeNull();
  });

  it('finds a favourite on the third page, not only on the newest', async () => {
    sent.pages.set('/cruising/favorites', { items: spots(0, 100) as never, nextCursor: 'p2' });
    sent.pages.set('/cruising/favorites?after=p2', {
      items: spots(100, 200) as never,
      nextCursor: 'p3',
    });
    sent.pages.set('/cruising/favorites?after=p3', { items: spots(200, 250) as never });
    expect(await isCruisingFavorite('spot-240')).toBe(true);
    expect(sent.paths).toHaveLength(3);
    sent.paths.length = 0;
    expect(await isCruisingFavorite('spot-999')).toBe(false);
    expect(sent.paths).toHaveLength(3);
    sent.paths.length = 0;
    expect(await isCruisingFavorite('spot-5')).toBe(true);
    expect(sent.paths).toHaveLength(1);
  });
});
