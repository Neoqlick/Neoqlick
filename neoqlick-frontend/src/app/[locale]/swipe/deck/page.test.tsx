import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  canUpload: true,
  photos: [] as Array<{ status: string; inAlbum: boolean }> | null,
  shown: [] as Array<{ hasPhotos: boolean }>,
}));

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
