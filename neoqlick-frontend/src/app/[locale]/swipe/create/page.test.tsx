import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  calls: [] as string[],
  gate: null as unknown,
  suspended: false,
  nickname: 'ana_88' as string | null,
  mine: [] as unknown,
  signedOut: false,
  webapp: null as string | null,
  props: null as Record<string, unknown> | null,
}));

class SignIn extends Error {}

vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('@/i18n/ClientMessages', () => ({
  APP_NAMESPACES: { swipeCompose: ['FlashComposer', 'Swipe.upload'] },
  ClientMessages: ({ extra, children }: { extra: string[]; children: ReactNode }) => (
    <div data-extra={extra.join(',')}>{children}</div>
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
  getSwipeStatus: async () => ({
    suspended: state.suspended,
    profile: { nickname: state.nickname },
  }),
}));
vi.mock('@/lib/api/swipe-social', () => ({
  listMyFlashes: async () => {
    if (state.mine instanceof Error) throw state.mine;
    return state.mine;
  },
}));
vi.mock('@/lib/webapp-request', () => ({ requestWebapp: async () => state.webapp }));
vi.mock('../Gate', () => ({ SwipeGate: async () => state.gate }));
vi.mock('../my-flashes/actions', () => ({
  listMineAction: async () => [],
  listMatchNamesAction: async () => ['ana'],
}));
vi.mock('@/components/app/MeShell', () => ({
  MeShell: ({ title, children }: { title: string; children: ReactNode }) => (
    <main data-title={title}>{children}</main>
  ),
}));
vi.mock('@/components/swipe/composer/FlashComposer', () => ({
  FlashComposer: (props: Record<string, unknown>) => {
    state.props = props;
    return <pre data-testid="composer">{JSON.stringify(props)}</pre>;
  },
}));

import SwipeCreatePage, { generateMetadata } from './page';

const soon = new Date(Date.now() + 3_600_000).toISOString();
const past = new Date(Date.now() - 3_600_000).toISOString();
const flash = (status: string, expiresAt = soon) => ({ id: 'x', status, expiresAt });

const render = async (locale = 'es') =>
  renderToStaticMarkup(await SwipeCreatePage({ params: Promise.resolve({ locale }) }));
const composer = (html: string) =>
  JSON.parse(
    html.match(/<pre data-testid="composer">(.*?)<\/pre>/)![1]!.replaceAll('&quot;', '"'),
  ) as Record<string, unknown>;

beforeEach(() => {
  state.calls = [];
  state.gate = null;
  state.suspended = false;
  state.nickname = 'ana_88';
  state.mine = [];
  state.signedOut = false;
  state.webapp = null;
  state.props = null;
});

describe('the composer page', () => {
  it('asks a signed-out visitor to sign in first, coming back to the composer', async () => {
    state.signedOut = true;
    await expect(render('en')).rejects.toBeInstanceOf(SignIn);
    expect(state.calls).toEqual(['requireUser /en/swipe/create']);
  });

  it('is never indexed', async () => {
    expect(await generateMetadata({ params: Promise.resolve({ locale: 'de' }) })).toMatchObject({
      robots: { index: false, follow: false },
    });
  });

  it('hands the composer the upload folder address and the words, whatever the person has live', async () => {
    state.mine = [flash('LIVE'), flash('LIVE'), flash('LIVE', past), flash('EXPIRED')];
    const html = await render('es');
    expect(html).toContain('data-extra="FlashComposer,Swipe.upload"');
    expect(composer(html)).toMatchObject({ uploadPath: '/es/swipe/api/flash' });
    // Three or more live Flashes change nothing: there is no count to hand over.
    expect(composer(html)).not.toHaveProperty('liveCount');
  });

  it('hands the browser only what can cross from the server: text, numbers and the one server action', async () => {
    await render('es');
    for (const [name, value] of Object.entries(state.props!)) {
      if (name === 'listMine' || name === 'listMatches' || name === 'places') continue;
      expect(['string', 'number'], name).toContain(typeof value);
    }
  });

  it('hands the composer the two place lookups as server actions, and nothing else of the places', async () => {
    await render('es');
    expect(Object.keys(state.props!.places as object).toSorted()).toEqual(['nearby', 'search']);
    for (const action of Object.values(state.props!.places as Record<string, unknown>)) {
      expect(typeof action).toBe('function');
    }
  });

  it('hands the composer the server action that lists the names a mention can use, and only that', async () => {
    await render('es');
    expect(typeof state.props!.listMatches).toBe('function');
    expect(await (state.props!.listMatches as () => Promise<string[]>)()).toEqual(['ana']);
  });

  it('sends a person whose account is incomplete to the account host to finish it', async () => {
    expect(composer(await render('fr'))).toMatchObject({
      completeHref: 'https://account.test/profile',
    });
  });

  it('builds the exits for the main host and for the Swipe host', async () => {
    expect(composer(await render('fr'))).toMatchObject({
      deckHref: '/fr/swipe/deck',
      viewerBase: '/fr/swipe/flash',
    });
    state.webapp = 'swipe';
    expect(composer(await render('fr'))).toMatchObject({
      deckHref: '/fr/deck',
      viewerBase: '/fr/flash',
      uploadPath: '/fr/swipe/api/flash',
    });
  });

  it('opens with no camera for a person who cannot publish: the restriction and My Flashes', async () => {
    state.suspended = true;
    state.gate = <p>suspended</p>;
    state.mine = [flash('HIDDEN')];
    const html = await render();
    expect(html).toContain('Swipe.flash.restricted.suspended');
    expect(html).toContain('<a href="/swipe/my-flashes">Swipe.flash.mine.title</a>');
    expect(html).not.toContain('data-testid="composer"');
  });

  it('shows the entry step to a restricted person with no Flashes', async () => {
    state.gate = <p>gate</p>;
    expect(await render()).toBe('<p>gate</p>');
  });

  it('asks for a username before the camera when there is none', async () => {
    state.nickname = null;
    const html = await render();
    expect(html).toContain('Swipe.flash.form.nicknameFirst');
    expect(html).not.toContain('data-testid="composer"');
  });

  it('opens the composer without reading the list of Flashes', async () => {
    state.mine = new Error('down');
    expect(composer(await render())).not.toHaveProperty('liveCount');
  });
});
