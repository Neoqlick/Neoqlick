import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';

const state = vi.hoisted(() => ({
  gate: null as unknown,
  webapp: 'swipe' as string | null,
  calls: [] as string[],
}));
const getPlacePage = vi.hoisted(() => vi.fn());
const redirectToCompletion = vi.hoisted(() => vi.fn());
class NotFound extends Error {}

vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new NotFound('not found');
  },
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async ({ namespace }: { namespace: string }) =>
    Object.assign((key: string) => `${namespace}.${key}`, {
      rich: (key: string) => `${namespace}.${key}`,
    }),
}));
vi.mock('@/i18n/locale', () => ({ resolveCruisingLocale: (value: string) => value }));
vi.mock('@/lib/auth/session', () => ({
  requireUser: async (_locale: string, path: string) => {
    state.calls.push(path);
  },
}));
vi.mock('@/lib/account-complete', () => ({ redirectToCompletion }));
vi.mock('@/lib/api/swipe', () => ({
  getSwipeStatus: async () => ({ profile: { blurPhotos: true } }),
}));
vi.mock('@/lib/api/swipe-places', () => ({ getPlacePage }));
vi.mock('@/lib/webapp-request', () => ({ requestWebapp: async () => state.webapp }));
vi.mock('../../Gate', () => ({ SwipeGate: async () => state.gate }));
vi.mock('@/components/app/MeShell', () => ({
  MeShell: ({ title, lead, children }: { title: string; lead?: string; children: ReactNode }) => (
    <main data-title={title} data-lead={lead}>
      {children}
    </main>
  ),
}));
vi.mock('@/components/swipe/PlaceMap', () => ({
  PlaceMap: (props: { mapToken: string | null; base: string }) => (
    <div data-map data-token={String(props.mapToken)} data-base={props.base} />
  ),
}));
vi.mock('@/components/swipe/PlacePeople', () => ({
  PlacePeople: (props: { people: unknown[]; blur: boolean }) => (
    <div data-people={props.people.length} data-blur={String(props.blur)} />
  ),
}));

import SwipePlacePage, { dynamic, generateMetadata } from './page';

const render = async (search: Record<string, string> = { flash: 'F1' }, key = 'N123') =>
  renderToStaticMarkup(
    (await SwipePlacePage({
      params: Promise.resolve({ locale: 'en', key }),
      searchParams: Promise.resolve(search),
    })) as ReactElement,
  );

const answer = (extra = {}) => ({
  place: { key: 'N123', name: 'Cafe Sol', kind: 'cafe', lat: 40.417, lon: -3.704 },
  mapToken: 'map-token-0123456789',
  satellite: true,
  people: [{}, {}],
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  state.gate = null;
  state.webapp = 'swipe';
  state.calls = [];
  getPlacePage.mockReset().mockResolvedValue(answer());
});

describe('the place page (/swipe/place/[key])', () => {
  it('asks the API for the place with the Flash it came from, and shows what it answers', async () => {
    const out = await render({ flash: 'F1', highlight: 'H1' });
    expect(getPlacePage).toHaveBeenCalledWith('N123', { flash: 'F1', highlight: 'H1' });
    expect(out).toContain('data-title="Cafe Sol"');
    expect(out).toContain('data-lead="FlashComposer.place.kinds.cafe"');
    expect(out).toContain('data-people="2"');
    expect(out).toContain('data-blur="true"');
    expect(out).toContain('data-base="/en"');
    expect(out).toContain('href="/en/highlight/H1"');
  });

  it('sends the archive context and goes back to the archived Flash', async () => {
    const out = await render({ flash: 'F1', archive: '1' });
    expect(getPlacePage).toHaveBeenCalledWith('N123', { flash: 'F1', archive: '1' });
    expect(out).toContain('href="/en/archive/F1"');
  });

  it('uses the app’s folder on the main host', async () => {
    state.webapp = null;
    const out = await render();
    expect(out).toContain('data-base="/en/swipe"');
    expect(out).toContain('href="/en/swipe/flash/F1"');
  });

  it('asks to sign in with a way back to this very page, Flash and context kept', async () => {
    await render();
    await render({ flash: 'F1', highlight: 'H 1' });
    await render({ flash: 'F1', archive: '1' });
    expect(state.calls).toEqual([
      '/en/swipe/place/N123?flash=F1',
      '/en/swipe/place/N123?flash=F1&highlight=H+1',
      '/en/swipe/place/N123?flash=F1&archive=1',
    ]);
  });

  it('names no kind it has no word for', async () => {
    getPlacePage.mockResolvedValue(answer({ place: { ...answer().place, kind: 'embassy' } }));
    expect(await render()).not.toContain('data-lead');
  });

  it('is the same 404 for an unknown place, a Flash not theirs, a wrong context and garbage', async () => {
    getPlacePage.mockRejectedValue(new ApiError(404, {}));
    await expect(render()).rejects.toBeInstanceOf(NotFound);
    getPlacePage.mockClear();
    await expect(render({}, 'N123')).rejects.toBeInstanceOf(NotFound);
    await expect(render({ flash: 'F1' }, 'nope')).rejects.toBeInstanceOf(NotFound);
    await expect(render({ flash: 'F1' }, 'N1%2F..')).rejects.toBeInstanceOf(NotFound);
    // Nothing is asked for what cannot be a place or a Flash.
    expect(getPlacePage).not.toHaveBeenCalled();
  });

  it('lets any other failure reach the error page, and finishes an incomplete account', async () => {
    getPlacePage.mockRejectedValueOnce(new ApiError(500, {}));
    await expect(render()).rejects.toBeInstanceOf(ApiError);
    getPlacePage.mockRejectedValueOnce(new ApiError(409, { code: 'ACCOUNT_INCOMPLETE' }));
    redirectToCompletion.mockImplementation(() => {
      throw new Error('redirect');
    });
    await expect(render()).rejects.toThrow('redirect');
    expect(redirectToCompletion).toHaveBeenCalledWith('en', 'swipe');
  });

  it('shows the gate instead, and asks the API for nothing, when the account is not let in', async () => {
    state.gate = <p>gate</p>;
    expect(await render()).toContain('gate');
    expect(getPlacePage).not.toHaveBeenCalled();
  });

  it('is never indexed, has a fixed title, keeps the Flash pages’ referrer policy and keeps the layout’s rating', async () => {
    const meta = await generateMetadata({ params: Promise.resolve({ locale: 'en' }) });
    expect(meta).toMatchObject({
      title: 'Swipe.place.title',
      robots: { index: false, follow: false },
      referrer: 'strict-origin',
    });
    expect(meta).not.toHaveProperty('other');
    expect(meta).not.toHaveProperty('alternates');
  });

  it('is read for each request and has no ad and no statistics', () => {
    expect(dynamic).toBe('force-dynamic');
    for (const file of ['./page.tsx', '../../layout.tsx']) {
      expect(readFileSync(new URL(file, import.meta.url), 'utf8')).not.toMatch(
        /AdZone|Analytics|umami/i,
      );
    }
  });
});
