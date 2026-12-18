import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  tray: null as unknown,
  closed: null as unknown,
  mine: [] as unknown[],
  matches: [] as unknown[],
  webapp: 'swipe' as string | null,
}));
const getClosedFlash = vi.hoisted(() => vi.fn());
const listMyFlashes = vi.hoisted(() => vi.fn());
const listSwipeMatches = vi.hoisted(() => vi.fn());
const redirectToCompletion = vi.hoisted(() => vi.fn());

vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock('@/i18n/locale', () => ({ resolveCruisingLocale: (value: string) => value }));
vi.mock('@/lib/auth/session', () => ({ requireUser: async () => undefined }));
vi.mock('@/lib/account-complete', () => ({ redirectToCompletion }));
vi.mock('@/lib/api/swipe', () => ({
  getSwipeStatus: async () => ({ profile: { blurPhotos: true } }),
  listSwipeMatches,
}));
vi.mock('@/lib/api/swipe-social', () => ({
  getFlashTray: async () => {
    if (state.tray === null) throw new Error('closed');
    return state.tray;
  },
  getClosedFlash,
  listMyFlashes,
}));
vi.mock('@/lib/webapp-request', () => ({ requestWebapp: async () => state.webapp }));
vi.mock('../../Gate', () => ({ SwipeGate: async () => null }));
vi.mock('@/components/swipe/FlashViewer', () => ({ FlashViewer: () => null }));

import SwipeFlashPage from './page';

const id = (n: number) => `0b1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a${String(n).padStart(2, '0')}`;
const tray = {
  mine: { photoId: null, nickname: 'me', live: 1 },
  people: [
    {
      nickname: 'ana',
      verified: true,
      fromMatch: false,
      photoId: 'p1',
      unseen: 2,
      ageHours: 1,
      flashes: [
        { id: id(1), once: false, seen: true, ageHours: 3 },
        { id: id(2), once: true, seen: false, ageHours: 2 },
      ],
    },
    {
      nickname: 'mia',
      verified: false,
      fromMatch: true,
      photoId: null,
      unseen: 1,
      ageHours: 0,
      flashes: [{ id: id(3), once: false, seen: false, ageHours: 0 }],
    },
  ],
};

const render = async (flashId: string) =>
  (await SwipeFlashPage({
    params: Promise.resolve({ locale: 'en', id: flashId }),
  })) as ReactElement<Record<string, any>>;

beforeEach(() => {
  vi.clearAllMocks();
  state.webapp = 'swipe';
  state.tray = tray;
  getClosedFlash.mockReset();
  listMyFlashes.mockReset().mockResolvedValue([]);
  listSwipeMatches
    .mockReset()
    .mockResolvedValue([
      { id: '22222222-2222-4222-8222-222222222222', partner: { nickname: 'mia' } },
    ]);
});

describe('the Flash page', () => {
  it('builds the sequence from the tray for an id in it, with no closed-view call', async () => {
    const { props } = await render(id(2));
    expect(props.start).toEqual({ person: 0, flash: 1 });
    expect(props.people.map((person: { nickname: string }) => person.nickname)).toEqual([
      'ana',
      'mia',
    ]);
    expect(props.people[0].flashes.map((flash: { id: string }) => flash.id)).toEqual([
      id(1),
      id(2),
    ]);
    expect(props.people[0].flashes[1]).toMatchObject({ once: true, ageHours: 2 });
    expect(props.blur).toBe(true);
    // The closed view is one more call only for an id outside the tray.
    expect(getClosedFlash).not.toHaveBeenCalled();
  });

  it('finds the conversation of a match for the reply, and only for a match', async () => {
    const { props } = await render(id(3));
    expect(props.start).toEqual({ person: 1, flash: 0 });
    expect(props.people[1].matchId).toBe('22222222-2222-4222-8222-222222222222');
    expect(props.people[0].matchId).toBeNull();
  });

  it('does not read the matches when nobody is one', async () => {
    state.tray = { ...tray, people: [tray.people[0]] };
    await render(id(1));
    expect(listSwipeMatches).not.toHaveBeenCalled();
  });

  it('opens an id outside the tray as a one-Flash sequence, the tray’s people after it', async () => {
    getClosedFlash.mockResolvedValue({
      id: id(9),
      nickname: 'zed',
      verified: false,
      once: true,
      seen: false,
      fromMatch: false,
      mine: false,
    });
    const { props } = await render(id(9));
    expect(getClosedFlash).toHaveBeenCalledWith(id(9));
    expect(props.start).toEqual({ person: 0, flash: 0 });
    expect(props.people.map((person: { nickname: string }) => person.nickname)).toEqual([
      'zed',
      'ana',
      'mia',
    ]);
    expect(props.people[0].flashes).toEqual([
      { id: id(9), once: true, seen: false, ageHours: null },
    ]);
  });

  it('still opens the closed view when the tray cannot be read', async () => {
    state.tray = null;
    getClosedFlash.mockResolvedValue({
      id: id(9),
      nickname: 'zed',
      verified: false,
      once: false,
      seen: false,
      fromMatch: false,
      mine: false,
    });
    const { props } = await render(id(9));
    expect(props.people).toHaveLength(1);
  });

  it('plays one’s own live Flashes, oldest first, from the one asked for', async () => {
    getClosedFlash.mockResolvedValue({
      id: id(7),
      nickname: null,
      verified: false,
      once: false,
      seen: true,
      fromMatch: false,
      mine: true,
    });
    const future = new Date(Date.now() + 3_600_000).toISOString();
    const past = new Date(Date.now() - 3_600_000).toISOString();
    // Newest first, as the API lists them: 8, 7 and an ended one.
    listMyFlashes.mockResolvedValue([
      { id: id(8), status: 'LIVE', expiresAt: future },
      { id: id(7), status: 'LIVE', expiresAt: future },
      { id: id(6), status: 'LIVE', expiresAt: past },
      { id: id(5), status: 'HIDDEN', expiresAt: future },
    ]);
    const { props } = await render(id(7));
    expect(props.people).toHaveLength(1);
    expect(props.people[0].mine).toBe(true);
    expect(props.people[0].flashes.map((flash: { id: string }) => flash.id)).toEqual([
      id(7),
      id(8),
    ]);
    expect(props.start).toEqual({ person: 0, flash: 0 });
    expect(listSwipeMatches).not.toHaveBeenCalled();
  });

  it('tells the viewer which of one’s own Flashes can be opened once, for the Highlight button', async () => {
    getClosedFlash.mockResolvedValue({
      id: id(7),
      nickname: null,
      verified: false,
      once: false,
      seen: true,
      fromMatch: false,
      mine: true,
    });
    const future = new Date(Date.now() + 3_600_000).toISOString();
    listMyFlashes.mockResolvedValue([
      { id: id(8), status: 'LIVE', expiresAt: future, viewMode: 'ONCE' },
      { id: id(7), status: 'LIVE', expiresAt: future, viewMode: 'WINDOW' },
    ]);
    const { props } = await render(id(7));
    expect(props.people[0].flashes.map((flash: { once: boolean }) => flash.once)).toEqual([
      false,
      true,
    ]);
  });

  it('gives one’s own sequence one’s own profile photo, nickname and age', async () => {
    state.tray = { ...tray, mine: { photoId: 'my-photo', nickname: 'me', live: 1 } };
    getClosedFlash.mockResolvedValue({
      id: id(7),
      nickname: null,
      verified: false,
      once: false,
      seen: true,
      fromMatch: false,
      mine: true,
    });
    // Ends in 21 h 30 min: published 2 whole hours ago.
    const ends = new Date(Date.now() + 21.5 * 3_600_000).toISOString();
    listMyFlashes.mockResolvedValue([{ id: id(7), status: 'LIVE', expiresAt: ends }]);
    const { props } = await render(id(7));
    expect(props.people[0]).toMatchObject({
      mine: true,
      photoId: 'my-photo',
      nickname: 'me',
      flashes: [{ id: id(7), ageHours: 2 }],
    });
  });

  it('says it is not available for an id the closed view answers 404, or a garbage id', async () => {
    const { ApiError } = await import('@/lib/api/errors');
    getClosedFlash.mockRejectedValue(new ApiError(404, { title: 'Not found' }));
    expect((await render(id(9))).props.people).toEqual([]);
    expect((await render('not-an-id')).props.people).toEqual([]);
  });

  it('uses the Swipe path outside the Swipe host', async () => {
    state.webapp = null;
    const { props } = await render(id(1));
    expect(props).toMatchObject({
      base: '/en/swipe',
      backHref: '/en/swipe/deck',
      fileBaseHref: '/en/swipe/flash-file',
      ownFileBaseHref: '/en/swipe/flash-file/own',
    });
  });
});
