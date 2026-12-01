import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  canUpload: true,
  photos: [] as Array<{ status: string; inAlbum: boolean }> | null,
}));

vi.mock('next-intl/server', () => ({
  getTranslations:
    async ({ namespace }: { namespace: string }) =>
    (key: string) =>
      `${namespace}.${key}`,
}));
vi.mock('@/lib/auth/session', () => ({ requireUser: vi.fn() }));
vi.mock('@/lib/api/swipe', () => ({
  getSwipeStatus: async () => ({ canUpload: state.canUpload, profile: {} }),
  listSwipeMatches: async () => [],
  listMySwipePhotos: async () => {
    if (state.photos === null) throw new Error('down');
    return state.photos;
  },
}));
vi.mock('../../Gate', () => ({ SwipeGate: async () => null }));
vi.mock('@/components/videochat/AdZone', () => ({ AdZone: () => null }));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

import SwipeMatchesPage from './page';

const lead = async () => {
  const out = renderToStaticMarkup(
    await SwipeMatchesPage({ params: Promise.resolve({ locale: 'en' }) } as never),
  );
  return out.includes('Swipe.matches.leadNoPhotos')
    ? 'leadNoPhotos'
    : out.includes('Swipe.matches.lead')
      ? 'lead'
      : 'none';
};

beforeEach(() => {
  state.canUpload = true;
  state.photos = [];
});

describe('Swipe matches: the lead for someone with no photo on view', () => {
  it('goes by having no LIVE photo, not by canUpload (which is true without verification)', async () => {
    state.canUpload = true;
    state.photos = [{ status: 'HIDDEN', inAlbum: false }];
    expect(await lead()).toBe('leadNoPhotos');
    state.photos = [];
    expect(await lead()).toBe('leadNoPhotos');
  });

  it('is the normal lead with a LIVE photo, even if an old API says canUpload is false', async () => {
    state.canUpload = false;
    state.photos = [{ status: 'LIVE', inAlbum: false }];
    expect(await lead()).toBe('lead');
  });

  it('does not nag when the list of photos cannot be read', async () => {
    state.photos = null;
    expect(await lead()).toBe('lead');
  });
});
