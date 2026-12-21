import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { routing } from '@/i18n/routing';
import {
  PAGE_ADDRESSES,
  PROFILE_NAME,
  PROFILE_ROUTES,
  isPageAddress,
  profileHref,
  profileName,
  routeProfile,
} from './profile-address';
import { NEOQLICK_APPS } from './hosts';
import { SHARED_PAGES, SITE_SECTIONS } from './webapps';

const root = process.cwd();
const pass = { action: 'pass' };

describe('routeProfile', () => {
  it('serves /name on the apps that have a profile, each in its own route', () => {
    expect(routeProfile('cruising', '/pepe_88', true)).toEqual({
      action: 'profile',
      app: 'cruising',
      route: 'members',
      name: 'pepe_88',
    });
    expect(routeProfile('swipe', '/pepe_88', true)).toEqual({
      action: 'profile',
      app: 'swipe',
      route: 'people',
      name: 'pepe_88',
    });
    // The other apps and hosts have no profile address (yet): adding one is a PROFILE_ROUTES entry.
    for (const app of ['videochat', null]) {
      expect(routeProfile(app, '/pepe_88', true), String(app)).toEqual(pass);
    }
    expect(Object.keys(PROFILE_ROUTES)).toEqual(['cruising', 'swipe']);
  });

  it('answers the lower-case address for upper case and a trailing slash, on navigations', () => {
    expect(routeProfile('cruising', '/Pepe_88', true)).toEqual({
      action: 'redirect',
      to: '/pepe_88',
    });
    expect(routeProfile('cruising', '/pepe_88/', true)).toEqual({
      action: 'redirect',
      to: '/pepe_88',
    });
    // A fetch that is not a navigation is just served.
    expect(routeProfile('cruising', '/Pepe_88', false)).toMatchObject({
      action: 'profile',
      name: 'pepe_88',
    });
  });

  it('sends the old addresses of every language to /name, and /{locale}/name to its language', () => {
    for (const locale of routing.locales) {
      for (const path of [`/${locale}/members/Pepe_88`, `/${locale}/cruising/members/pepe_88/`]) {
        expect(routeProfile('cruising', path, true), path).toEqual({
          action: 'redirect',
          to: '/pepe_88',
          locale,
        });
        // Not a navigation: served where it is.
        expect(routeProfile('cruising', path, false), path).toEqual(pass);
      }
      expect(routeProfile('cruising', `/${locale}/pepe_88`, true)).toEqual({
        action: 'language',
        locale,
        to: '/pepe_88',
      });
    }
  });

  it('leaves everything else to the host', () => {
    for (const path of [
      '/',
      '/en',
      '/en/map',
      '/en/members',
      '/en/members/map',
      '/en/members/pepe_88/photos',
      '/en/members/a-b',
      '/en/cruising/spots/the-beach',
      '/pe',
      '/a-b-c',
      '/pepe_88/photos',
      `/${'a'.repeat(21)}`,
      '/map',
      '/Map',
      '/robots',
      '//pepe_88',
    ]) {
      expect(routeProfile('cruising', path, true), path).toEqual(pass);
    }
  });
});

describe("a person's address on Swipe", () => {
  it('sends the old routes to /name and keeps the pages of the host', () => {
    expect(routeProfile('swipe', '/en/people/Pepe_88', true)).toEqual({
      action: 'redirect',
      to: '/pepe_88',
      locale: 'en',
    });
    expect(routeProfile('swipe', '/es/swipe/people/pepe_88', true)).toEqual({
      action: 'redirect',
      to: '/pepe_88',
      locale: 'es',
    });
    // A page is never a person: /deck, /matches, /photos and /people are Swipe's own.
    for (const page of ['/deck', '/matches', '/photos', '/people', '/img', '/rules']) {
      expect(routeProfile('swipe', page, true), page).toEqual(pass);
    }
    // /en/members/x is Cruising's address, not Swipe's.
    expect(routeProfile('swipe', '/en/members/pepe_88', true)).toEqual(pass);
  });

  it('links to /name, or to the long route with the language for a name that is a page', () => {
    expect(profileHref('swipe', 'pepe_88')).toEqual({ href: '/pepe_88', short: true });
    expect(profileHref('swipe', 'deck')).toEqual({ href: '/swipe/people/deck', short: false });
  });
});

describe('profile names and links', () => {
  it('is a profile name when it has the username pattern and is not a page', () => {
    expect(profileName('Pepe_88')).toBe('pepe_88');
    expect(profileName('map')).toBeNull();
    expect(profileName('MAP')).toBeNull();
    expect(profileName('pe')).toBeNull();
    expect(profileName('pepe.88')).toBeNull();
    expect(PROFILE_NAME.test('a'.repeat(20))).toBe(true);
    expect(isPageAddress('Notifications')).toBe(true);
  });

  it('links to /name, or to the old route for a name that equals a page address', () => {
    expect(profileHref('cruising', 'pepe_88')).toEqual({ href: '/pepe_88', short: true });
    expect(profileHref('cruising', 'map')).toEqual({ href: '/cruising/members/map', short: false });
  });
});

/** The names a page of a host answers at the root of its address. */
function pageNames(): string[] {
  const names = new Set<string>();
  const dirs = (path: string) =>
    readdirSync(join(root, path), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  // Every app's pages: their profiles come later, and a name taken now would block them.
  for (const app of NEOQLICK_APPS) {
    for (const name of dirs(`src/app/[locale]/${app}`)) names.add(name);
  }
  for (const name of dirs('src/app/[locale]')) {
    // A group is no part of the address: its folders are at the root (`(shell)/chats`).
    const group = name.startsWith('(');
    for (const at of group ? dirs(`src/app/[locale]/${name}`) : [name]) names.add(at);
  }
  for (const name of dirs('src/app')) names.add(name);
  // Route files of the app's root: robots.txt, sitemap.xml, manifest.webmanifest.
  for (const entry of readdirSync(join(root, 'src/app'))) {
    const stem = /^(robots|sitemap|manifest)\.tsx?$/.exec(entry)?.[1];
    if (stem) names.add(stem);
  }
  for (const name of readdirSync(join(root, 'public'))) names.add(name);
  for (const name of [...SHARED_PAGES, ...SITE_SECTIONS, ...NEOQLICK_APPS, ...routing.locales]) {
    names.add(name);
  }
  // Next's own, and the segments no page may be asked for by.
  for (const name of ['_next', '_vercel', 'api', 'locales', 'app']) names.add(name);
  return [...names].filter((name) => !name.startsWith('['));
}

/** The names the API refuses to new usernames, read from its source. */
function reservedByTheApi(): Set<string> {
  const source = readFileSync(
    join(root, '../neoqlick-backend/src/modules/auth/auth.schemas.ts'),
    'utf8',
  );
  const body = /RESERVED_USERNAMES = new Set\(\[([\s\S]*?)\]\);/.exec(source)?.[1] ?? '';
  const words = body.replace(/\/\/.*$/gm, '');
  return new Set([...words.matchAll(/'([^']+)'/g)].map((match) => match[1]!));
}

describe('page addresses (a page always wins, and no new username can equal one)', () => {
  it('lists every page of the root of a host that could be a username', () => {
    // A name with a dot or a hyphen (`robots.txt`, `my-spots`) can never be a username.
    expect(pageNames()).toContain('chats');
    const missing = pageNames()
      .map((name) => name.toLowerCase())
      .filter((name) => PROFILE_NAME.test(name) && !PAGE_ADDRESSES.includes(name));
    expect(missing, 'a page was added without being reserved in PAGE_ADDRESSES').toEqual([]);
  });

  it('is refused to new usernames by the API, compared as it does (without _ and .)', () => {
    const reserved = reservedByTheApi();
    expect(reserved.size).toBeGreaterThan(40);
    const open = PAGE_ADDRESSES.filter((name) => PROFILE_NAME.test(name)).filter(
      (name) => !reserved.has(name.replace(/[._]/g, '')),
    );
    expect(open, 'RESERVED_USERNAMES (neoqlick-backend auth.schemas.ts) lacks these').toEqual([]);
  });

  it('keeps every entry lower-case and unique', () => {
    expect(PAGE_ADDRESSES.every((name) => name === name.toLowerCase())).toBe(true);
    expect(new Set(PAGE_ADDRESSES).size).toBe(PAGE_ADDRESSES.length);
  });
});
