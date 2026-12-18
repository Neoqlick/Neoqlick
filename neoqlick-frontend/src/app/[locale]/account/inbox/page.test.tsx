import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import type { InboxItem, InboxPage } from '@/lib/inbox';

const api = vi.hoisted(() => {
  const state = {
    impl: (async () => undefined) as (filter: unknown) => Promise<unknown>,
    calls: [] as unknown[],
  };
  return {
    state,
    inbox: (filter: unknown) => {
      state.calls.push(filter);
      return state.impl(filter);
    },
  };
});
vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}(${Object.values(values).join(',')})` : key,
}));
vi.mock('@/lib/auth/session', () => ({ requireUser: async () => ({ id: 'u' }) }));
vi.mock('@/lib/api/inbox', () => ({ getInbox: api.inbox }));
vi.mock('@/lib/account-links', () => ({ accountPath: (path: string) => path }));
vi.mock('@/lib/inbox-links', () => ({
  inboxAppUrl: (app: string, locale: string, path = '') =>
    `https://${app}.example/${locale}${path}`,
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('@/components/app/PageHeader', () => ({ PageHeader: () => null }));

import AccountInboxPage from './page';

const resolveWith = (value: unknown) => {
  api.state.impl = async () => value;
};
const failWith = (error: unknown) => {
  api.state.impl = async () => {
    throw error;
  };
};

const row = (over: Partial<InboxItem> = {}): InboxItem => ({
  app: 'SWIPE',
  id: 'm1',
  name: 'Ana',
  unread: 0,
  mine: false,
  lastMessageAt: '2026-12-02T10:00:00.000Z',
  createdAt: '2026-12-01T10:00:00.000Z',
  ...over,
});
const page = (over: Partial<InboxPage> = {}): InboxPage => ({
  items: [],
  nextCursor: null,
  apps: { SWIPE: 'OK', CRUISING: 'OK' },
  ...over,
});
const render = async (search: Record<string, string> = {}) =>
  renderToStaticMarkup(
    await AccountInboxPage({
      params: Promise.resolve({ locale: 'es' }),
      searchParams: Promise.resolve(search),
    }),
  );

describe('the inbox page', () => {
  beforeEach(() => {
    api.state.calls.length = 0;
  });

  it('lists rows of the two apps separately, each linking to its own host', async () => {
    resolveWith(
      page({
        items: [
          row({ app: 'CRUISING', id: 'c9', name: 'Ana' }),
          row({ app: 'SWIPE', id: 'm1', name: 'Ana', unread: 3, mine: true }),
        ],
      }),
    );
    const html = await render();
    expect(html).toContain('href="https://cruising.example/es/messages/c9"');
    expect(html).toContain('href="https://swipe.example/es/matches/m1"');
    // Two rows, no grouping: the same name appears once per row.
    expect(html).not.toContain('alsoOn');
    // The unread row says "New" and its count in words for a screen reader, and "You replied".
    expect(html).toContain('new');
    expect(html).toContain('unread(3)');
    expect(html).toContain('youReplied');
  });

  it('shows 99+ for a long count and reads it as "more than 99"', async () => {
    resolveWith(page({ items: [row({ unread: 100 })] }));
    const html = await render();
    expect(html).toContain('99+');
    expect(html).toContain('unreadMore');
  });

  it('never prefetches: row links are plain anchors, the filters opt out of prefetch', async () => {
    resolveWith(page({ items: [row()], nextCursor: 'next-1' }));
    const html = await render({ app: 'swipe' });
    expect(html).toContain('/inbox?app=swipe&amp;cursor=next-1');
    expect(html).toContain('rel="noreferrer"');
  });

  it('asks the API for the filters of the address and nothing else', async () => {
    resolveWith(page());
    await render({ app: 'cruising', unread: 'true', cursor: 'c-1', limit: '50', x: 'y' });
    expect(api.state.calls).toEqual([{ app: 'cruising', unread: true, cursor: 'c-1' }]);
  });

  it('shows the Load more link only with a next cursor, and a way back with a cursor', async () => {
    resolveWith(page({ items: [row()] }));
    const last = await render({ cursor: 'c-1' });
    expect(last).not.toContain('loadMore');
    expect(last).toContain('newest');
    expect(await render()).not.toContain('newest');
  });

  it('says where conversations come from when there are none, and offers all when unread is empty', async () => {
    resolveWith(page());
    expect(await render()).toContain('emptyBody');
    const unread = await render({ unread: 'true' });
    expect(unread).toContain('emptyUnreadBody');
    expect(unread).toContain('showAll');
  });

  it('explains old terms and a suspension with a link to the app, and omits an app not entered', async () => {
    resolveWith(page({ apps: { SWIPE: 'TERMS', CRUISING: 'SUSPENDED' } }));
    const html = await render();
    expect(html).toContain('terms(apps.swipe.name)');
    expect(html).toContain('suspended(apps.cruising.name)');
    expect(html).toContain('href="https://swipe.example/es"');
    expect(html).toContain('href="https://cruising.example/es"');

    resolveWith(page({ apps: { SWIPE: 'NOT_ENTERED', CRUISING: 'OK' } }));
    const quiet = await render();
    expect(quiet).not.toContain('terms(');
    expect(quiet).not.toContain('suspended(');
    expect(quiet).not.toContain('https://swipe.example/es"');
  });

  it('shows an error with a way back, never an empty list, when the API fails or refuses the cursor', async () => {
    failWith(new ApiError(400, { title: 'Bad Request' }));
    const bad = await render({ cursor: 'junk' });
    expect(bad).toContain('errorTitle');
    expect(bad).not.toContain('emptyBody');
    expect(bad).toContain('newest');
    failWith(new ApiError(503, { title: 'Service Unavailable' }));
    expect(await render()).toContain('errorTitle');
  });

  it('lets a lost session through to the layout', async () => {
    failWith(new ApiError(401, { title: 'Unauthorized' }));
    let caught: unknown = null;
    try {
      await render();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).status).toBe(401);
  });
});
