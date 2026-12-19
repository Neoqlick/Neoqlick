import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { hasAdultLabel, UNLABELLED_PAGES } from './adult-label';

vi.mock('@/lib/env', () => ({ env: { SITE_URL: 'https://neoqlick.com' } }));
const { WEBAPP_PUBLIC_PATHS } = await import('./webapp-seo');

const root = join(import.meta.dirname, '..', '..');
const source = (path: string) => readFileSync(join(root, path), 'utf8');

describe('where `rating: adult` goes', () => {
  it('is off on the pages that are not explicit and on everywhere else', () => {
    // The list in "SEO and installable apps" of the architecture.
    expect(UNLABELLED_PAGES).toEqual({
      cruising: ['', '/health', '/rules', '/takedown', '/terms-of-use', '/privacy-policy'],
      videochat: ['', '/rules'],
      swipe: [],
    });
    for (const path of ['/map', '/places', '/places/es', '/places/es/madrid', '/spots/x']) {
      expect(hasAdultLabel('cruising', path), path).toBe(true);
    }
    expect(hasAdultLabel('cruising', '/health')).toBe(false);
    expect(hasAdultLabel('videochat', '')).toBe(false);
    expect(hasAdultLabel('videochat', '/room')).toBe(true);
    for (const path of ['', '/rules', '/takedown', '/deck']) {
      expect(hasAdultLabel('swipe', path), path).toBe(true);
    }
  });

  it('decides every public page a sitemap lists, so a new one cannot be left unchecked', () => {
    // Each public page of an app either keeps the label or is on the list above: listed here too.
    const KEEPS: Record<string, string[]> = {
      cruising: ['/map', '/places'],
      videochat: [],
      swipe: ['', '/rules', '/takedown'],
    };
    for (const [app, paths] of Object.entries(WEBAPP_PUBLIC_PATHS)) {
      for (const path of paths ?? []) {
        const known =
          UNLABELLED_PAGES[app as keyof typeof UNLABELLED_PAGES].includes(path) ||
          (KEEPS[app] ?? []).includes(path);
        expect(known, `${app} ${path}`).toBe(true);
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
});
