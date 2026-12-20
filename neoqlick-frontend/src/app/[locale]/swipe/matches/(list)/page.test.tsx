import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  canUpload: true,
  photos: [] as Array<{ status: string; inAlbum: boolean }> | null,
  matches: [] as unknown[],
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
  listSwipeMatches: async () => state.matches,
  listMySwipePhotos: async () => {
    if (state.photos === null) throw new Error('down');
    return state.photos;
  },
}));
vi.mock('@/lib/inbox-links', () => ({
  inboxPageUrl: (locale: string) => `https://account.example/${locale}/inbox`,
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
  state.matches = [];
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

describe('Swipe matches: a link to each person’s profile', () => {
  const match = (nickname: string) => ({
    id: `m-${nickname}`,
    partner: { nickname, verified: false, photoId: null, albumPhotos: 0 },
    lastMessage: null,
    unread: 0,
  });
  const html = async () =>
    renderToStaticMarkup(
      await SwipeMatchesPage({ params: Promise.resolve({ locale: 'en' }) } as never),
    );

  it('links to the short address with a plain link, beside the chat link and never inside it', async () => {
    state.matches = [match('ana_88')];
    const out = await html();
    expect(out).toContain('<a href="/ana_88"');
    expect(out).toContain('aria-label="Swipe.profileView.viewProfileOf"');
    // The chat link is its own: a link inside a link is not valid.
    expect(out).toContain('<a href="/swipe/matches/m-ana_88"');
    expect(out.indexOf('</a>')).toBeLessThan(out.indexOf('<a href="/ana_88"'));
  });

  it('uses the app’s own route, with the language, for a name that is a page of the host', async () => {
    state.matches = [match('deck')];
    expect(await html()).toContain('<a href="/en/swipe/people/deck"');
  });
});

describe('Swipe matches: the link to the inbox', () => {
  it('is shown to everyone on the page, as Inbox, and names no app', async () => {
    const html = renderToStaticMarkup(
      await SwipeMatchesPage({ params: Promise.resolve({ locale: 'en' }) } as never),
    );
    const link = html.match(/<a href="https:\/\/account\.example[^>]*>[^<]*<\/a>/)?.[0];
    expect(link).toBe(
      '<a href="https://account.example/en/inbox" class="link-alone">Swipe.matches.inbox</a>',
    );
    expect(link).not.toMatch(/cruising|allMessages/i);
  });
});
