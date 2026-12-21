import { readdirSync, type Dirent } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { routing } from '@/i18n/routing';

const host = vi.hoisted(() => ({ value: 'swipe.neoqlick.com' }));

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host: host.value }),
}));
vi.mock('next/server', () => ({ connection: async () => undefined }));

// Slugs that start like a private segment: a robots rule that matches anywhere would block them.
const CITIES = [
  ['ES', 'madrid'],
  ['ES', 'menorca'],
  ['ES', 'merida'],
  ['MX', 'mexico'],
  ['MX', 'medellin'],
  ['US', 'new-york'],
  ['GB', 'newcastle'],
  ['AU', 'melbourne'],
  ['US', 'memphis'],
  ['IT', 'roma'],
  ['IT', 'rooms-town'],
  ['FR', 'trips-sur-mer'],
  ['DE', 'members-hausen'],
  ['PT', 'api-city'],
] as const;
const SPOTS = [
  'men-to-men-mtm',
  'meetups-sauna',
  'new-moon',
  'my-spots-bar',
  'rooms-club',
  'trips-bar',
  'members-club',
  'messages-cafe',
  'api-bar',
  'media-sauna',
  'cruising-park',
  'me',
];
vi.mock('@/lib/api/cruising', () => ({
  listCruisingSitemap: async () => [
    // every city has 3 good spots (the index threshold), and Madrid has the ones that start like
    // a private page
    ...CITIES.flatMap(([countryCode, citySlug]) =>
      ['sauna', 'park', 'beach'].map((kind) => ({
        slug: `${citySlug}-${kind}`,
        countryCode,
        citySlug,
        descriptionLength: 120,
        reviewCount: 0,
        updatedAt: '2026-11-01T00:00:00.000Z',
      })),
    ),
    ...SPOTS.map((slug) => ({
      slug,
      countryCode: 'ES',
      citySlug: 'madrid',
      descriptionLength: 120,
      reviewCount: 0,
      updatedAt: '2026-11-01T00:00:00.000Z',
    })),
  ],
}));

const { default: robots } = await import('./robots');
const { hostSitemapEntries } = await import('@/lib/sitemap');
const sitemap = () => hostSitemapEntries(host.value);
const { ACCOUNT_SEGMENTS, APP_PRIVATE_SEGMENTS, APP_PUBLIC_SEGMENTS } =
  await import('@/lib/robots-rules');
const { SHARED_PAGES } = await import('@/lib/webapps');

const LOCALES: readonly string[] = routing.locales;
const APPS = ['cruising', 'swipe', 'videochat'] as const;

/** Top-level `[param]` folders that were looked at and classified on purpose (none today). */
const CLASSIFIED_DYNAMIC: Record<(typeof APPS)[number], readonly string[]> = {
  cruising: [],
  swipe: [],
  videochat: [],
};

/**
 * The first-segment folders of an app: route groups `(name)` do not appear in the address, so they
 * are read through; private (`_x`) and parallel (`@x`) folders are not routes. A dynamic `[param]`
 * folder is returned as it is, so the test can refuse it.
 */
function routeFolders(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry: Dirent) => {
    if (!entry.isDirectory() || /^[_@]/.test(entry.name)) return [];
    if (/^\(.*\)$/.test(entry.name)) return routeFolders(join(dir, entry.name));
    return [entry.name];
  });
}

async function disallowed(value: string): Promise<string[]> {
  host.value = value;
  const rules = (await robots()).rules;
  const rule = Array.isArray(rules) ? rules[0] : rules;
  const list = rule?.disallow;
  return typeof list === 'string' ? [list] : (list ?? []);
}

/** A robots pattern as Google reads it: a prefix of path and query, `*` any run, `$` the end. */
function patternRegExp(pattern: string): RegExp {
  const anchored = pattern.endsWith('$');
  const body = (anchored ? pattern.slice(0, -1) : pattern)
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${body}${anchored ? '$' : ''}`);
}

/** Google's decision: the longest matching rule wins; on a tie, allow wins. */
function isAllowed(url: string, allow: string[], disallow: string[]): boolean {
  const { pathname, search } = new URL(url);
  const target = pathname + search;
  const longest = (rules: string[]) =>
    rules.reduce(
      (best, rule) => (patternRegExp(rule).test(target) ? Math.max(best, rule.length) : best),
      -1,
    );
  return longest(allow) >= longest(disallow);
}

async function robotsOf(value: string): Promise<{ allow: string[]; disallow: string[] }> {
  host.value = value;
  const rules = (await robots()).rules;
  const rule = Array.isArray(rules) ? rules[0]! : rules;
  const list = (v: string | string[] | undefined) => (typeof v === 'string' ? [v] : (v ?? []));
  return { allow: list(rule.allow), disallow: list(rule.disallow) };
}

describe('the robots matcher', () => {
  it('follows the longest match, `*` and `$`', () => {
    expect(isAllowed('https://x.com/es/me', ['/'], ['/es/me$', '/es/me/'])).toBe(false);
    expect(isAllowed('https://x.com/es/meetups', ['/'], ['/es/me$', '/es/me/'])).toBe(true);
    expect(isAllowed('https://x.com/es/me', ['/'], ['/*/me'])).toBe(false);
    expect(isAllowed('https://x.com/es/spots/men-to-men-mtm', ['/'], ['/*/me'])).toBe(false);
    expect(isAllowed('https://x.com/es/me', ['/es/me'], ['/es/me'])).toBe(true);
  });
});

describe('robots.txt', () => {
  it('lists each private page of Swipe per language, tied to the first segment', async () => {
    const list = await disallowed('swipe.neoqlick.com');
    for (const l of LOCALES) {
      for (const path of ['deck', 'me', 'my-flashes', 'create', 'flash-file', 'now', 'notices']) {
        expect(list).toContain(`/${l}/${path}$`);
        expect(list).toContain(`/${l}/${path}/`);
      }
    }
    expect(list.some((rule) => rule.startsWith('/*'))).toBe(false);
  });

  it('keeps the private pages of Videochat and its old address out of search', async () => {
    const list = await disallowed('videochat.neoqlick.com');
    for (const path of ['room', 'contacts', 'me', 'settings', 'videochat']) {
      expect(list).toContain(`/es/${path}$`);
    }
    expect(list).not.toContain('/es/rules$');
    expect(list.some((rule) => rule.startsWith('/*'))).toBe(false);
  });

  it('adds nothing of Flash or Now to the other hosts', async () => {
    for (const other of ['cruising.neoqlick.com', 'videochat.neoqlick.com', 'neoqlick.com']) {
      const list = await disallowed(other);
      for (const path of ['flash', 'highlight', 'archive', 'create', 'my-flashes', 'now']) {
        expect(list, other).not.toContain(`/en/${path}$`);
      }
    }
  });

  it('disallows everything on the admin and account hosts', async () => {
    for (const h of ['admin.neoqlick.com', 'account.neoqlick.com']) {
      host.value = h;
      expect((await robots()).rules).toEqual([{ userAgent: '*', disallow: '/' }]);
    }
  });
});

describe('robots.txt of the app host', () => {
  it('blocks nothing, so the noindex of every answer is read, and names no sitemap', async () => {
    host.value = 'app.neoqlick.com';
    const answer = await robots();
    expect(answer).toEqual({ rules: [{ userAgent: '*', allow: '/' }] });
    expect(await sitemap()).toEqual([]);
  });
});

describe('what robots.txt allows', () => {
  const HOSTS = [
    'neoqlick.com',
    'cruising.neoqlick.com',
    'swipe.neoqlick.com',
    'videochat.neoqlick.com',
  ];

  it.each(HOSTS)('never blocks a URL of the sitemap of %s', async (h) => {
    const { allow, disallow } = await robotsOf(h);
    host.value = h;
    const urls = (await sitemap()).map((entry) => entry.url);
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) expect(isAllowed(url, allow, disallow), url).toBe(true);
  });

  it('lists the fixture cities and spots in the cruising sitemap', async () => {
    host.value = 'cruising.neoqlick.com';
    const urls = (await sitemap()).map((entry) => entry.url);
    for (const url of [
      'https://cruising.neoqlick.com/es/places/mx/mexico',
      'https://cruising.neoqlick.com/es/places/us/new-york',
      'https://cruising.neoqlick.com/fr/places/au/melbourne',
      'https://cruising.neoqlick.com/en/places/es/menorca',
      'https://cruising.neoqlick.com/de/places/gb/newcastle',
      'https://cruising.neoqlick.com/pt/places/it/roma',
      'https://cruising.neoqlick.com/it/spots/men-to-men-mtm',
    ]) {
      expect(urls).toContain(url);
    }
  });

  it.each(APPS)('blocks every private folder of %s in every language', async (app) => {
    const { allow, disallow } = await robotsOf(`${app}.neoqlick.com`);
    const base = join(import.meta.dirname, '[locale]', app);
    const all = routeFolders(base);
    // A dynamic first segment would match any address: it has to be classified on purpose.
    expect(
      all.filter((f) => f.startsWith('[') && !CLASSIFIED_DYNAMIC[app].includes(f)),
      'dynamic top-level folder',
    ).toEqual([]);
    const folders = all.filter((f) => !f.startsWith('['));
    const known = new Set([...APP_PRIVATE_SEGMENTS[app], ...APP_PUBLIC_SEGMENTS[app]]);
    // A new folder has to be said to be public or private.
    expect(folders.filter((folder) => !known.has(folder))).toEqual([]);
    for (const folder of folders.filter((f) => APP_PRIVATE_SEGMENTS[app].includes(f))) {
      for (const l of LOCALES) {
        for (const tail of ['', '/', '/x/y', '?a=1', '/x?a=1']) {
          const url = `https://${app}.neoqlick.com/${l}/${folder}${tail}`;
          expect(isAllowed(url, allow, disallow), url).toBe(false);
        }
      }
    }
    for (const folder of APP_PUBLIC_SEGMENTS[app]) {
      for (const l of LOCALES) {
        const url = `https://${app}.neoqlick.com/${l}/${folder}`;
        expect(isAllowed(url, allow, disallow), url).toBe(true);
      }
    }
  });

  it('blocks every shared page of the app hosts', () => {
    for (const page of SHARED_PAGES) expect(ACCOUNT_SEGMENTS as readonly string[]).toContain(page);
  });

  it.each(HOSTS)('blocks the sign-in pages in every language on %s', async (h) => {
    const { allow, disallow } = await robotsOf(h);
    for (const l of LOCALES) {
      for (const path of ['login', 'register']) {
        expect(isAllowed(`https://${h}/${l}/${path}`, allow, disallow)).toBe(false);
      }
      // the language home and a look-alike address stay open
      expect(isAllowed(`https://${h}/${l}`, allow, disallow)).toBe(true);
      expect(isAllowed(`https://${h}/${l}/login-help`, allow, disallow)).toBe(true);
    }
  });
});
