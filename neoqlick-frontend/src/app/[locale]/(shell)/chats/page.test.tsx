import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTranslator } from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import type { InboxFilter, InboxItem, InboxPage, InboxState } from '@/lib/inbox';
import en from '@/messages/en.json';

/* Chats for each of its audiences, in English and with the site's real words. */

const api = vi.hoisted(() => ({
  answer: (() => null) as (filter: unknown) => unknown,
  calls: [] as unknown[],
}));
vi.mock('@/lib/api/inbox', () => ({
  getInbox: async (filter: unknown) => {
    api.calls.push(filter);
    return api.answer(filter);
  },
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
  unstable_rethrow: () => {},
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async ({ namespace }: { namespace: string }) =>
    createTranslator({ locale: 'en', messages: en, namespace: namespace as never }),
}));
vi.mock('@/lib/auth/session', () => ({ requireUser: async () => ({ id: 'u' }) }));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: ReactNode }) => (
    <a data-router="" href={href}>
      {children}
    </a>
  ),
}));

import ChatsPage from './page';

const row = (app: 'SWIPE' | 'CRUISING', id: string, over: Partial<InboxItem> = {}): InboxItem => ({
  app,
  id,
  name: `name_${id}`,
  unread: 0,
  mine: false,
  lastMessageAt: '2026-12-02T10:00:00.000Z',
  createdAt: '2026-12-01T10:00:00.000Z',
  ...over,
});
const ROWS = [row('CRUISING', 'c1', { unread: 2 }), row('SWIPE', 's1', { mine: true })];

/** The API's list for a person with these states: its own filters, and rows only of `OK` apps. */
function person(SWIPE: InboxState, CRUISING: InboxState, rows = ROWS) {
  const apps = { SWIPE, CRUISING };
  api.answer = (asked): InboxPage => {
    const filter = asked as InboxFilter;
    return {
      apps,
      nextCursor: null,
      items: rows.filter(
        (item) =>
          apps[item.app] === 'OK' &&
          (!filter.app || filter.app.toUpperCase() === item.app) &&
          (!filter.unread || item.unread > 0),
      ),
    };
  };
}
const render = async (search: Record<string, string | undefined> = {}) =>
  renderToStaticMarkup(
    await ChatsPage({
      params: Promise.resolve({ locale: 'en' }),
      searchParams: Promise.resolve(search),
    }),
  );
const hrefs = (html: string) => [...html.matchAll(/<a[^>]* href="([^"]*)"/g)].map((m) => m[1]);

beforeEach(() => {
  api.calls.length = 0;
});

describe('Chats of a person of one app', () => {
  it.each([
    ['Swipe', 'OK', 'NOT_ENTERED', '/en/swipe/matches/s1', /cruising/i],
    ['Cruising', 'NOT_ENTERED', 'OK', '/en/cruising/messages/c1', /swipe/i],
  ] as const)('only %s: a plain list that never names the other', async (...given) => {
    const [, swipe, cruising, href, other] = given;
    person(swipe, cruising);
    const html = await render();
    expect(hrefs(html)).toEqual([href]);
    expect(html).not.toMatch(other);
    // Its own name is not on the row either, nor any filter: there is nothing to tell apart.
    expect(html.replaceAll(href, '')).not.toMatch(/swipe|cruising/i);
    expect(html).not.toContain('<nav');
  });

  it('obeys no filter of an address, and names nothing for it', async () => {
    person('OK', 'NOT_ENTERED');
    for (const search of [{ app: 'cruising' }, { app: 'cruising', unread: 'true' }]) {
      const html = await render(search);
      expect(hrefs(html)).toEqual(['/en/swipe/matches/s1']);
      expect(html).not.toMatch(/cruising/i);
    }
  });

  it.each([
    ['OK', 'NOT_ENTERED', en.Shell.chats.empty.swipe],
    ['NOT_ENTERED', 'OK', en.Shell.chats.empty.cruising],
  ] as const)('with no chats yet (%s, %s) says how one starts', async (swipe, cruising, body) => {
    person(swipe, cruising, []);
    const html = await render();
    expect(html).toContain(body);
    expect(html).not.toMatch(/swipe|cruising/i);
  });

  it('says one line, with its link, for new terms or a suspension, and no empty state', async () => {
    person('TERMS', 'NOT_ENTERED');
    let html = await render();
    expect(hrefs(html)).toEqual(['/en/swipe/deck']);
    expect(html).toContain('Swipe has new terms');
    expect(html).not.toMatch(/cruising/i);
    expect(html).not.toContain('data-empty-state');

    person('NOT_ENTERED', 'SUSPENDED');
    html = await render();
    expect(hrefs(html)).toEqual(['/en/cruising/me']);
    expect(html).toContain('Your access to Cruising is paused');
    expect(html).not.toMatch(/swipe/i);
    expect(html).not.toContain('data-empty-state');
  });
});

describe('Chats of a person of both apps', () => {
  it('is one list, each row with its app in text, and the filters', async () => {
    person('OK', 'OK');
    const html = await render();
    expect(html).toContain('aria-label="Cruising, name_c1, 2 unread"');
    expect(html).toContain('aria-label="Swipe, name_s1, You replied"');
    expect(hrefs(html)).toEqual([
      '/chats',
      '/chats?app=swipe',
      '/chats?app=cruising',
      '/chats?unread=true',
      '/chats',
      '/en/cruising/messages/c1',
      '/en/swipe/matches/s1',
    ]);
    // A row is a page load of its own, never the router's.
    expect(html).not.toMatch(/data-router="" href="\/en\//);
  });

  it('keeps the filter of the address and asks once', async () => {
    person('OK', 'OK');
    const html = await render({ app: 'cruising', unread: 'true' });
    expect(api.calls).toEqual([{ app: 'cruising', unread: true, cursor: null }]);
    expect(html).toContain('/en/cruising/messages/c1');
    expect(html).not.toContain('/en/swipe/matches/s1');
  });

  it('lists the app that is open and says a line for the one that is not', async () => {
    person('SUSPENDED', 'OK');
    const html = await render();
    expect(html).toContain('/en/cruising/messages/c1');
    expect(html).toContain('Your access to Swipe is paused');
    expect(hrefs(html)).toContain('/en/swipe/deck');
  });
});

describe('Chats of a person of no app', () => {
  it('names none and leads to Discover by a page load', async () => {
    person('NOT_ENTERED', 'NOT_ENTERED');
    const html = await render();
    expect(html).toContain(en.Shell.chats.emptyTitle);
    expect(hrefs(html)).toEqual(['/en/swipe/deck']);
    expect(html).not.toContain('data-router');
    expect(html.replaceAll('/en/swipe/deck', '')).not.toMatch(/swipe|cruising|videochat/i);
  });
});

describe('Chats when the list cannot be read', () => {
  it('is an error that names no app, never an empty list', async () => {
    api.answer = () => {
      throw new ApiError(502);
    };
    const html = await render();
    expect(html).toContain(en.Shell.chats.errorTitle);
    expect(html).not.toContain(en.Shell.chats.emptyTitle);
    expect(html).not.toMatch(/swipe|cruising/i);
  });

  it('comes back here after signing in when the session is over', async () => {
    api.answer = () => {
      throw new ApiError(401);
    };
    await expect(render()).rejects.toThrow('REDIRECT /en/login?next=%2Fen%2Fchats');
  });
});
