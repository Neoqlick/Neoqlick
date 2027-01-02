import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const listCruisingFavoritesPage = vi.hoisted(() => vi.fn());
vi.mock('next-intl/server', () => ({
  getTranslations: async () =>
    Object.assign(
      (key: string, values?: Record<string, unknown>) =>
        `${key}${values ? JSON.stringify(values) : ''}`,
      {},
    ),
}));
vi.mock('@/lib/auth/session', () => ({ requireUser: vi.fn() }));
vi.mock('@/lib/api/cruising', () => ({
  getCruisingStatus: async () => ({}),
  listCruisingFavoritesPage,
}));
vi.mock('../Gate', () => ({ CruisingGate: async () => null }));
vi.mock('../actions', () => ({ favoriteAction: vi.fn() }));
vi.mock('@/components/app/ActionForm', () => ({
  ActionForm: ({ children }: { children: React.ReactNode }) => <form>{children}</form>,
}));
vi.mock('@/components/cruising/PagedLinks', () => ({
  PagedLinks: ({ nextHref, firstHref }: { nextHref: string | null; firstHref: string | null }) => (
    <p>
      {nextHref ? <a href={nextHref}>Cruising.paging.more</a> : null}
      {firstHref ? <a href={firstHref}>Cruising.paging.first</a> : null}
    </p>
  ),
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

import CruisingFavoritesPage from './page';

const CURSOR = '2027-01-01T10:00:00.000Z_11111111-1111-4111-8111-111111111111';
const favorite = (n: number) => ({
  spot: {
    id: `id-${n}`,
    slug: `spot-${n}`,
    name: `Spot ${n}`,
    type: 'PARK',
    ratingAvg: 0,
    ratingCount: 0,
  },
  here: 0,
  savedAt: '2027-01-01T10:00:00.000Z',
});
const render = async (search: { after?: string } = {}) =>
  renderToStaticMarkup(
    await CruisingFavoritesPage({
      params: Promise.resolve({ locale: 'en' }),
      searchParams: Promise.resolve(search),
    }),
  );

beforeEach(() => listCruisingFavoritesPage.mockReset());

describe('the favourites page with many spots', () => {
  it('shows every spot of a page of 100, with no counter and no full message', async () => {
    listCruisingFavoritesPage.mockResolvedValue({
      items: Array.from({ length: 100 }, (_, i) => favorite(i)),
      nextCursor: CURSOR,
    });
    const html = await render();
    expect(html.match(/<li/g)).toHaveLength(100);
    expect(html).not.toContain('full');
    expect(listCruisingFavoritesPage).toHaveBeenCalledWith(undefined);
  });

  it('links to the next page with the cursor, and back to the newest from a later one', async () => {
    listCruisingFavoritesPage.mockResolvedValue({ items: [favorite(1)], nextCursor: CURSOR });
    const first = await render();
    expect(first).toContain(`/cruising/favorites?after=${encodeURIComponent(CURSOR)}`);
    expect(first).toContain('Cruising.paging.more');
    expect(first).not.toContain('Cruising.paging.first');
    listCruisingFavoritesPage.mockResolvedValue({ items: [favorite(2)], nextCursor: null });
    const last = await render({ after: CURSOR });
    expect(listCruisingFavoritesPage).toHaveBeenLastCalledWith(CURSOR);
    expect(last).not.toContain('Cruising.paging.more');
    expect(last).toContain('Cruising.paging.first');
  });

  it('starts over when the cursor is not one the API wrote', async () => {
    listCruisingFavoritesPage.mockResolvedValue({ items: [favorite(1)], nextCursor: null });
    await render({ after: '<script>alert(1)</script>' });
    expect(listCruisingFavoritesPage).toHaveBeenCalledWith(undefined);
  });
});
