import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';

const state = vi.hoisted(() => ({
  calls: [] as string[],
  gate: null as unknown,
  social: { flash: true } as unknown,
  suspended: false,
  nickname: 'ana_88' as string | null,
  mine: null as unknown,
  viewers: {} as Record<string, unknown>,
  signedOut: false,
}));

class NotFound extends Error {}
class SignIn extends Error {}

vi.mock('next/navigation', () => ({
  notFound: () => {
    state.calls.push('notFound');
    throw new NotFound();
  },
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async ({ namespace }: { namespace: string }) =>
    Object.assign((key: string) => `${namespace}.${key}`, {
      rich: (key: string) => `${namespace}.${key}`,
    }),
}));
vi.mock('@/lib/auth/session', () => ({
  requireUser: async (_locale: string, next: string) => {
    state.calls.push(`requireUser ${next}`);
    if (state.signedOut) throw new SignIn();
  },
}));
vi.mock('@/lib/account-links', () => ({
  accountUrl: (_locale: string, path = '') => `https://account.test${path}`,
}));
vi.mock('@/lib/api/swipe', () => ({
  getSwipeStatus: async () => {
    state.calls.push('status');
    return {
      social: state.social,
      suspended: state.suspended,
      profile: { nickname: state.nickname },
    };
  },
}));
vi.mock('@/lib/api/swipe-social', () => ({
  VIEWERS_MAX_PAGES: 20,
  listMyFlashes: async () => {
    state.calls.push('mine');
    if (state.mine instanceof Error) throw state.mine;
    return state.mine;
  },
  listFlashViewers: async (id: string, pages = 1) => {
    state.calls.push(`viewers ${id} ${pages}`);
    const answer = state.viewers[id];
    if (answer instanceof Error) throw answer;
    return answer;
  },
}));
vi.mock('../Gate', () => ({ SwipeGate: async () => state.gate }));
vi.mock('./actions', () => ({
  publishFlashAction: Object.assign(async () => ({}), { bind: () => 'publish-bound' }),
}));
vi.mock('@/components/app/MeShell', () => ({
  MeShell: ({ title, children }: { title: string; children: ReactNode }) => (
    <main data-title={title}>{children}</main>
  ),
}));
vi.mock('@/components/swipe/FlashForm', () => ({
  FlashForm: ({ action }: { action: unknown }) => <form data-action={String(action)} />,
}));
vi.mock('@/components/swipe/MyFlashes', () => ({
  MyFlashes: ({
    flashes,
    endsAt,
    withViewers = true,
  }: {
    flashes: unknown[];
    endsAt: number | null;
    withViewers?: boolean;
  }) => <pre data-testid="mine">{JSON.stringify({ flashes, endsAt, withViewers })}</pre>,
}));

import SwipeCreatePage, { generateMetadata } from './page';

const soon = new Date(Date.now() + 3_600_000).toISOString();
const past = new Date(Date.now() - 3_600_000).toISOString();
const ID_A = '0b1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5b';
const ID_B = '1c2f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5b';

const flash = (id: string, status: string, expiresAt = soon) => ({
  id,
  ref: `F${id.slice(0, 4)}`,
  status,
  viewMode: 'WINDOW',
  audience: 'DECK',
  expiresAt,
  views: status === 'LIVE' ? 2 : null,
});

const run = (locale = 'en', search: Record<string, string | string[] | undefined> = {}) =>
  SwipeCreatePage({
    params: Promise.resolve({ locale }),
    searchParams: Promise.resolve(search),
  });
const render = async (search: Record<string, string | string[] | undefined> = {}) =>
  renderToStaticMarkup(await run('en', search));
const mineOf = (html: string) =>
  JSON.parse(
    html
      .match(/<pre data-testid="mine">(.*?)<\/pre>/)![1]!
      .replaceAll('&quot;', '"')
      .replaceAll('&amp;', '&'),
  ) as {
    flashes: { id: string; live: boolean; viewers: unknown }[];
    endsAt: number | null;
    withViewers: boolean;
  };

beforeEach(() => {
  state.calls = [];
  state.gate = null;
  state.social = { flash: true };
  state.suspended = false;
  state.nickname = 'ana_88';
  state.mine = [];
  state.viewers = {};
  state.signedOut = false;
});

describe('the page when Flash is closed or the account is restricted', () => {
  it.each([
    ['no field', {}],
    ['a missing social block', undefined],
    ['false', { flash: false }],
    ['a value that is not true', { flash: 'yes' }],
    ['null', { flash: null }],
  ])('answers 404 with %s when the person has no Flashes', async (_name, social) => {
    state.social = social;
    state.mine = [];
    await expect(run()).rejects.toBeInstanceOf(NotFound);
    expect(state.calls).toEqual(['requireUser /en/swipe/create', 'status', 'mine', 'notFound']);
  });

  it('answers 404 before the entry step when Flash is closed and the person has no Flashes', async () => {
    state.social = { flash: false };
    state.gate = <p>gate</p>;
    state.mine = [];
    await expect(run()).rejects.toBeInstanceOf(NotFound);
  });

  it('keeps My Flashes (and delete) reachable without the form when Flash is closed and the person has Flashes', async () => {
    state.social = { flash: false };
    state.mine = [flash(ID_A, 'LIVE'), flash(ID_B, 'HIDDEN')];
    const html = await render();
    expect(html).toContain('data-title="Swipe.flash.mine.title"');
    expect(html).toContain('Swipe.flash.restricted.closed');
    expect(html).not.toContain('<form');
    const mine = mineOf(html);
    expect(mine.withViewers).toBe(false);
    expect(mine.flashes).toHaveLength(2);
    expect(mine.flashes[0]!.viewers).toBeNull();
    expect(state.calls.filter((call) => call.startsWith('viewers'))).toEqual([]);
  });

  it('keeps My Flashes reachable without the form when suspended and the person has Flashes', async () => {
    state.suspended = true;
    state.gate = <p>suspended</p>;
    state.mine = [flash(ID_A, 'HIDDEN')];
    const html = await render();
    expect(html).toContain('Swipe.flash.restricted.suspended');
    expect(html).not.toContain('<form');
    expect(mineOf(html).withViewers).toBe(false);
  });

  it('keeps My Flashes reachable without the form when rules changed and the person has Flashes', async () => {
    state.gate = <p>terms</p>;
    state.mine = [flash(ID_A, 'LIVE')];
    const html = await render();
    expect(html).toContain('Swipe.flash.restricted.terms');
    expect(html).not.toContain('<form');
    expect(mineOf(html).withViewers).toBe(false);
  });

  it('asks a signed-out visitor to sign in first, so it says nothing of itself', async () => {
    state.signedOut = true;
    await expect(run()).rejects.toBeInstanceOf(SignIn);
    expect(state.calls).toEqual(['requireUser /en/swipe/create']);
  });
});

describe('the page when Flash is on for the person', () => {
  it('shows the entry step when restricted and the person has no Flashes', async () => {
    state.gate = <p>gate</p>;
    state.mine = [];
    expect(await render()).toBe('<p>gate</p>');
  });

  it('shows the form, bound to the language, and the empty list', async () => {
    const html = await render();
    expect(html).toContain('data-title="Swipe.flash.title"');
    expect(html).toContain('data-action="publish-bound"');
    expect(html).toContain('Swipe.flash.mine.empty');
  });

  it('asks for the username before the form when there is none', async () => {
    state.nickname = null;
    const html = await render();
    expect(html).not.toContain('<form');
    expect(html).toContain('Swipe.flash.form.nicknameFirst');
  });

  it('says so, and nothing else, when the list cannot be read', async () => {
    state.mine = new ApiError(503);
    const html = await render();
    expect(html).toContain('Swipe.flash.mine.loadError');
    expect(html).not.toContain('data-testid="mine"');
  });

  it('reads the list of the live ones only, and gives the nearest end', async () => {
    state.mine = [
      flash(ID_A, 'LIVE'),
      flash('b2', 'HIDDEN'),
      flash('c3', 'EXPIRED', past),
      flash('d4', 'LIVE', past),
    ];
    state.viewers = {
      [ID_A]: { items: [{ ref: 'r', nickname: 'x', reaction: null }], total: 1, pages: 1 },
    };
    const mine = mineOf(await render());
    expect(mine.flashes.map((one) => [one.id, one.live])).toEqual([
      [ID_A, true],
      ['b2', false],
      ['c3', false],
      ['d4', false],
    ]);
    expect(state.calls.filter((call) => call.startsWith('viewers'))).toEqual([`viewers ${ID_A} 1`]);
    expect(mine.flashes[0]!.viewers).toEqual({
      items: [{ ref: 'r', nickname: 'x', reaction: null }],
      total: 1,
      pages: 1,
    });
    expect(mine.flashes[1]!.viewers).toBeNull();
    expect(mine.endsAt).toBe(Date.parse(soon));
  });

  it('loads more pages for the requested Flash only, capped at the limit', async () => {
    state.mine = [flash(ID_A, 'LIVE'), flash(ID_B, 'LIVE')];
    state.viewers = {
      [ID_A]: { items: [], total: 250, pages: 3 },
      [ID_B]: { items: [], total: 5, pages: 1 },
    };
    await render({ more: ID_A, pages: '3' });
    expect(state.calls.filter((call) => call.startsWith('viewers'))).toEqual([
      `viewers ${ID_A} 3`,
      `viewers ${ID_B} 1`,
    ]);

    state.calls = [];
    await render({ more: ID_A, pages: '999' });
    expect(state.calls.filter((call) => call.startsWith('viewers'))).toEqual([
      `viewers ${ID_A} 20`,
      `viewers ${ID_B} 1`,
    ]);

    state.calls = [];
    await render({ more: 'not-a-uuid', pages: '3' });
    expect(state.calls.filter((call) => call.startsWith('viewers'))).toEqual([
      `viewers ${ID_A} 1`,
      `viewers ${ID_B} 1`,
    ]);
  });

  it('keeps the Flash and says the list could not be read when only that fails', async () => {
    state.mine = [flash(ID_A, 'LIVE')];
    state.viewers = { [ID_A]: new ApiError(429) };
    const mine = mineOf(await render());
    expect(mine.flashes).toHaveLength(1);
    expect(mine.flashes[0]!.viewers).toBeNull();
  });

  it('has no end to wait for with no live Flash', async () => {
    state.mine = [flash('b2', 'HELD')];
    expect(mineOf(await render()).endsAt).toBeNull();
  });
});

describe('metadata of the page', () => {
  it('keeps it out of search and asks the API nothing', async () => {
    const result = await generateMetadata({ params: Promise.resolve({ locale: 'en' }) });
    expect(result.robots).toEqual({ index: false, follow: false });
    expect(result.title).toBe('Swipe.flash.title');
    expect(state.calls).toEqual([]);
  });
});
