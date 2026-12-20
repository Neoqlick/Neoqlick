import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { MUST_CARRY_THE_LABEL, MUST_NOT_CARRY_THE_LABEL } from '../../e2e/adult-label-pages';
import { hasAdultLabel, matchesPage, UNLABELLED_PAGES } from './adult-label';
import type { Webapp } from './webapps';

vi.mock('@/lib/env', () => ({ env: { SITE_URL: 'https://neoqlick.com' } }));
const { WEBAPP_PUBLIC_PATHS } = await import('./webapp-seo');

const root = join(import.meta.dirname, '..', '..');
const source = (path: string) => readFileSync(join(root, path), 'utf8');

describe('where `rating: adult` goes', () => {
  it('is off on the pages that are not explicit and on everywhere else', () => {
    // The list in "SEO and installable apps" of the architecture.
    expect(UNLABELLED_PAGES).toEqual({
      cruising: [
        '',
        '/health',
        '/health/*/*',
        '/places',
        '/places/*',
        '/places/*/*',
        '/rules',
        '/takedown',
        '/terms-of-use',
        '/privacy-policy',
      ],
      videochat: ['', '/rules', '/random-video-chat', '/safe-video-chat', '/gay-video-chat'],
      swipe: [],
    });
  });

  it('agrees with the shared lists of pages with and without the label (also read by the browser test)', () => {
    for (const [app, paths] of Object.entries(MUST_NOT_CARRY_THE_LABEL)) {
      // The portal carries no label by its layouts: only the web apps are in `hasAdultLabel`.
      if (app === 'portal') continue;
      for (const path of paths) {
        expect(hasAdultLabel(app as Webapp, path), `${app} ${path}`).toBe(false);
      }
    }
    for (const [app, paths] of Object.entries(MUST_CARRY_THE_LABEL)) {
      for (const path of paths) {
        expect(hasAdultLabel(app as Webapp, path), `${app} ${path}`).toBe(true);
      }
    }
    // The video chat's room and Swipe's other pages are behind a sign-in: labelled.
    expect(hasAdultLabel('videochat', '/room')).toBe(true);
    for (const path of ['/deck', '/matches']) expect(hasAdultLabel('swipe', path), path).toBe(true);
    // The places and the health pages of any city, not only the seeded one.
    for (const path of ['/places/pt', '/places/pt/lisboa', '/health/fr/paris']) {
      expect(hasAdultLabel('cruising', path), path).toBe(false);
    }
    // A spot, the map and what is behind a sign-in stay labelled, also where a path starts like a free one.
    for (const path of [
      '/spots/x',
      '/map',
      '/places/es/madrid/extra',
      '/health/es',
      '/me',
      '/rooms',
    ]) {
      expect(hasAdultLabel('cruising', path), path).toBe(true);
    }
  });

  it('matches a segment wildcard on whole segments only', () => {
    expect(matchesPage('/places/*', '/places/es')).toBe(true);
    expect(matchesPage('/places/*', '/places')).toBe(false);
    expect(matchesPage('/places/*', '/places/es/madrid')).toBe(false);
    expect(matchesPage('/places/*/*', '/places/es/madrid')).toBe(true);
    expect(matchesPage('/places', '/places/es')).toBe(false);
    expect(matchesPage('', '')).toBe(true);
  });

  it('decides every public page a sitemap lists, so a new one cannot be left unchecked', () => {
    // Each public page of an app either keeps the label or is on the list above: listed here too.
    for (const [app, paths] of Object.entries(WEBAPP_PUBLIC_PATHS)) {
      for (const path of paths ?? []) {
        const decided =
          MUST_NOT_CARRY_THE_LABEL[app as keyof typeof MUST_NOT_CARRY_THE_LABEL].includes(path) ||
          MUST_CARRY_THE_LABEL[app as keyof typeof MUST_CARRY_THE_LABEL].includes(path);
        expect(decided, `${app} ${path} is on neither list of e2e/adult-label-pages.ts`).toBe(true);
        // And the lists agree with the code that decides.
        const listedOff = MUST_NOT_CARRY_THE_LABEL[app as keyof typeof MUST_NOT_CARRY_THE_LABEL];
        expect(hasAdultLabel(app as Webapp, path), `${app} ${path}`).toBe(
          !listedOff.includes(path),
        );
      }
    }
  });

  it('is set by the layouts that label every page, and by no layout of the portal', () => {
    for (const app of ['cruising', 'videochat', 'swipe']) {
      expect(source(`src/app/[locale]/${app}/layout.tsx`), app).toMatch(/rating: 'adult'/);
    }
    const portal = source('src/app/[locale]/neoqlick/layout.tsx');
    expect(portal.replace(/\/\/[^\n]*/g, '')).not.toMatch(/rating/);
    // Nor the account host's pages.
    expect(source('src/app/[locale]/layout.tsx')).not.toMatch(/rating/);
  });

  it('is taken off by the helper that reads the list by the real path, and by no page itself', () => {
    expect(source('src/lib/webapp-seo.ts')).toContain('hasAdultLabel(app, path)');
    const pages = [
      'cruising/page.tsx',
      'cruising/health/page.tsx',
      'cruising/health/[country]/[city]/page.tsx',
      'cruising/places/page.tsx',
      'cruising/places/[country]/page.tsx',
      'cruising/rules/page.tsx',
      'cruising/places/[country]/[city]/page.tsx',
      'cruising/spots/[slug]/page.tsx',
      'videochat/page.tsx',
      'videochat/rules/page.tsx',
      'swipe/rules/page.tsx',
    ];
    for (const file of pages) {
      const text = source(`src/app/[locale]/${file}`);
      expect(text, file).toContain('webappMetadata(');
      // No page decides the label on its own: the path it passes does.
      expect(text, file).not.toMatch(/\badult:/);
      expect(text.replace(/\/\/[^\n]*/g, ''), file).not.toMatch(/rating: ['"]/);
    }
  });

  it('gives the video chat’s supporting pages their label by the same helper', () => {
    // The pages share one component that passes the page’s real path to the helper.
    const shared = source('src/components/videochat/SupportPage.tsx');
    expect(shared).toContain('webappMetadata(');
    expect(shared).toContain('path: VIDEOCHAT_PAGE_PATH[page]');
    expect(shared.replace(/\/\/[^\n]*/g, '')).not.toMatch(/rating|adult:/);
    for (const [key, folder] of [
      ['random', 'random-video-chat'],
      ['safe', 'safe-video-chat'],
      ['gay', 'gay-video-chat'],
    ]) {
      expect(source(`src/app/[locale]/videochat/${folder}/page.tsx`), folder).toContain(
        `supportPageMetadata('${key}'`,
      );
    }
  });
});
