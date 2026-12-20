import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { PROFILE_NAME } from './profile-address';
import { APP_PRIVATE_SEGMENTS, APP_PUBLIC_SEGMENTS } from './robots-rules';
import { hasAdultLabel } from './adult-label';
import {
  VIDEOCHAT_PAGES,
  VIDEOCHAT_PAGE_PATH,
  VIDEOCHAT_PAGE_PATHS,
  videochatPageHref,
} from './videochat-pages';

vi.mock('@/lib/env', () => ({ env: { SITE_URL: 'https://neoqlick.com' } }));
const { WEBAPP_PUBLIC_PATHS } = await import('./webapp-seo');

const root = join(import.meta.dirname, '..', '..');

describe('the Videochat supporting pages', () => {
  it('have one English slug each, in every language, with a hyphen', () => {
    expect(VIDEOCHAT_PAGE_PATH).toEqual({
      random: '/random-video-chat',
      safe: '/safe-video-chat',
      gay: '/gay-video-chat',
    });
    expect(VIDEOCHAT_PAGE_PATHS).toEqual([
      '/random-video-chat',
      '/safe-video-chat',
      '/gay-video-chat',
    ]);
    for (const page of VIDEOCHAT_PAGES) {
      // A hyphen can never be in a username, so no profile address can equal the page.
      expect(PROFILE_NAME.test(VIDEOCHAT_PAGE_PATH[page].slice(1)), page).toBe(false);
      expect(videochatPageHref(page)).toBe(`/videochat${VIDEOCHAT_PAGE_PATH[page]}`);
    }
  });

  it('each have a route folder named as the slug', () => {
    for (const path of VIDEOCHAT_PAGE_PATHS) {
      expect(
        existsSync(join(root, 'src/app/[locale]/videochat', path.slice(1), 'page.tsx')),
        path,
      ).toBe(true);
    }
  });

  it('are public, indexable pages: in the sitemap, public for robots and not private', () => {
    for (const path of VIDEOCHAT_PAGE_PATHS) {
      expect(WEBAPP_PUBLIC_PATHS.videochat, path).toContain(path);
      expect(APP_PUBLIC_SEGMENTS.videochat, path).toContain(path.slice(1));
      expect(APP_PRIVATE_SEGMENTS.videochat, path).not.toContain(path.slice(1));
    }
    // And on no other app.
    for (const app of ['swipe', 'cruising'] as const) {
      for (const path of VIDEOCHAT_PAGE_PATHS) {
        expect(WEBAPP_PUBLIC_PATHS[app] ?? [], `${app} ${path}`).not.toContain(path);
      }
    }
  });

  it('carry no `rating: adult`, while the room still does', () => {
    for (const path of VIDEOCHAT_PAGE_PATHS)
      expect(hasAdultLabel('videochat', path), path).toBe(false);
    expect(hasAdultLabel('videochat', '/room')).toBe(true);
    expect(hasAdultLabel('swipe', '/random-video-chat')).toBe(true);
  });
});
