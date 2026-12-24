import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  canUpload: true,
  photos: [] as Array<{ status: string; inAlbum: boolean }> | null,
  shown: [] as Array<{ hasPhotos: boolean }>,
  tray: null as null | { people: unknown[]; mine: { live: number; photoId?: string | null } },
  mine: [] as Array<{ id: string; status: string; expiresAt: string }>,
  mineCalls: 0,
  trays: [] as Array<{
    ownFlashId: string | null;
    base: string;
    blur: boolean;
    lives: Array<{ id: string }>;
    tray: { people: unknown[]; mine: { live: number; photoId: string | null } };
  }>,
  webapp: null as string | null,
  lives: [] as Array<{ id: string }> | null,
  liveCalls: 0,
}));

vi.mock('server-only', () => ({}));
vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock('@/lib/auth/session', () => ({ requireUser: vi.fn() }));
vi.mock('@/lib/api/swipe', () => ({
  getSwipeStatus: async () => ({ canUpload: state.canUpload, profile: {}, superLikesLeft: 1 }),
  getSwipeDeck: async () => [],
  listMySwipePhotos: async () => {
    if (state.photos === null) throw new Error('down');
    return state.photos;
  },
}));
vi.mock('@/lib/api/swipe-social', () => ({
  getFlashTray: async () => {
    if (state.tray === null) throw new Error('down');
    return state.tray;
  },
  listLiveStreams: async () => {
    state.liveCalls += 1;
    if (state.lives === null) throw new Error('down');
    return state.lives;
  },
  listMyFlashes: async () => {
    state.mineCalls += 1;
    return state.mine;
  },
}));
vi.mock('@/lib/webapp-request', () => ({ requestWebapp: async () => state.webapp }));
vi.mock('@/components/swipe/FlashTray', () => ({
  FlashTray: (props: {
    ownFlashId: string | null;
    base: string;
    blur: boolean;
    lives: Array<{ id: string }>;
    tray: { people: unknown[]; mine: { live: number; photoId: string | null } };
  }) => {
    state.trays.push(props);
    return null;
  },
}));
vi.mock('../Gate', () => ({ SwipeGate: async () => null }));
vi.mock('../actions', () => ({
  blockPersonAction: vi.fn(),
  deckAction: vi.fn(),
  reportAction: vi.fn(),
  undoAction: vi.fn(),
  voteAction: vi.fn(),
}));
vi.mock('@/components/videochat/AdZone', () => ({ AdZone: () => null }));
vi.mock('@/components/swipe/SwipeDeck', () => ({
  SwipeDeck: (props: { hasPhotos: boolean }) => {
    state.shown.push(props);
    return null;
  },
}));

import SwipeDeckPage from './page';

const hasPhotos = async () => {
  state.shown.length = 0;
  renderToStaticMarkup(await SwipeDeckPage({ params: Promise.resolve({ locale: 'en' }) } as never));
  return state.shown[0]!.hasPhotos;
};

beforeEach(() => {
  state.canUpload = true;
  state.photos = [];
  state.tray = null;
  state.mine = [];
  state.mineCalls = 0;
  state.trays.length = 0;
  state.webapp = null;
  state.lives = [];
  state.liveCalls = 0;
});

describe('Swipe deck: "share yours" goes by having a LIVE photo', () => {
  it('is offered to someone with none, although canUpload is true without verification', async () => {
    state.photos = [{ status: 'HIDDEN', inAlbum: false }];
    expect(await hasPhotos()).toBe(false);
  });

  it('is not offered with a LIVE photo, even if an old API says canUpload is false', async () => {
    state.canUpload = false;
    state.photos = [{ status: 'LIVE', inAlbum: false }];
    expect(await hasPhotos()).toBe(true);
  });

  it('is not offered when the list cannot be read', async () => {
    state.photos = null;
    expect(await hasPhotos()).toBe(true);
  });
});

describe('Swipe deck: the Flash tray', () => {
  const render = async () =>
    renderToStaticMarkup(
      await SwipeDeckPage({ params: Promise.resolve({ locale: 'en' }) } as never),
    );

  it('is hidden when the tray cannot be read, and the deck stays', async () => {
    await render();
    expect(state.trays).toHaveLength(0);
    expect(state.shown.length).toBeGreaterThan(0);
  });

  it('opens the own circle on the oldest live Flash, and reads the list only when there is one', async () => {
    state.tray = { people: [], mine: { live: 0 } };
    await render();
    expect(state.trays[0]!.ownFlashId).toBeNull();
    expect(state.mineCalls).toBe(0);

    state.tray = { people: [], mine: { live: 2 } };
    const far = new Date(Date.now() + 3_600_000).toISOString();
    state.mine = [
      { id: 'new', status: 'LIVE', expiresAt: far },
      { id: 'old', status: 'LIVE', expiresAt: far },
    ];
    await render();
    expect(state.trays[1]!.ownFlashId).toBe('old');
    expect(state.trays[1]!.base).toBe('/en/swipe');
  });

  it('builds its links without the app prefix on the Swipe host', async () => {
    state.tray = { people: [], mine: { live: 0 } };
    state.webapp = 'swipe';
    await render();
    expect(state.trays[0]!.base).toBe('/en');
  });

  it('gives the tray the people who are live, read on the server, and draws no row of its own', async () => {
    state.tray = { people: [], mine: { live: 0, photoId: null } };
    state.lives = [{ id: 'L1' }, { id: 'L2' }];
    const html = await render();
    expect(state.liveCalls).toBe(1);
    expect(state.trays[0]!.lives).toEqual([{ id: 'L1' }, { id: 'L2' }]);
    expect(html).not.toContain('ringsNav');
  });

  it('still shows the people who are live when the Flash tray cannot be read', async () => {
    state.tray = null;
    state.lives = [{ id: 'L1' }];
    await render();
    expect(state.trays).toHaveLength(1);
    expect(state.trays[0]!.lives).toEqual([{ id: 'L1' }]);
    expect(state.trays[0]!.tray).toEqual({
      people: [],
      mine: { photoId: null, nickname: null, live: 0 },
    });
  });

  it('shows no row when neither can be read or both are empty, and the deck stays', async () => {
    state.tray = null;
    state.lives = null;
    await render();
    state.lives = [];
    await render();
    expect(state.trays).toHaveLength(0);
    expect(state.shown.length).toBeGreaterThan(0);
  });

  it('keeps the Flash tray when the list of Lives fails', async () => {
    state.tray = { people: [], mine: { live: 0, photoId: null } };
    state.lives = null;
    await render();
    expect(state.trays[0]!.lives).toEqual([]);
  });
});
