import { readdirSync, type Dirent } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHATS_COUNT_MAX, chatsBadge, chatsUnread, shellCurrent, SHELL_ENTRIES } from './shell-bar';
import { WEBAPPS } from './webapps';

const APP_DIR = join(import.meta.dirname, '..', 'app', '[locale]');

/** Every page under a folder, as an address of the app host: groups dropped, slots left out. */
function pages(dir: string, at: string): string[] {
  const entries: Dirent[] = readdirSync(dir, { withFileTypes: true });
  return [
    ...(entries.some((entry) => entry.isFile() && entry.name === 'page.tsx') ? [at || '/'] : []),
    ...entries.flatMap((entry) => {
      if (!entry.isDirectory() || /^[@_]/.test(entry.name)) return [];
      const group = /^\(.*\)$/.test(entry.name);
      return pages(join(dir, entry.name), group ? at : `${at}/${entry.name}`);
    }),
  ];
}

/** Which entry every page of the host marks. A page added without its line here fails the test. */
const MARKED: Record<string, string[]> = {
  discover: [
    '/swipe',
    '/swipe/deck',
    '/swipe/flash/[id]',
    '/swipe/now',
    '/swipe/people/[nickname]',
    '/swipe/place/[key]',
  ],
  map: [
    '/cruising',
    '/cruising/favorites',
    '/cruising/health',
    '/cruising/health/[country]/[city]',
    '/cruising/map',
    '/cruising/meetups',
    '/cruising/meetups/[id]',
    '/cruising/members/[nickname]',
    '/cruising/my-spots',
    '/cruising/my-spots/[id]',
    '/cruising/places',
    '/cruising/places/[country]',
    '/cruising/places/[country]/[city]',
    '/cruising/rooms',
    '/cruising/rooms/[country]/[city]',
    '/cruising/spots/[slug]',
    '/cruising/trips',
  ],
  create: ['/create', '/cruising/new', '/swipe/create', '/swipe/live/go'],
  live: [
    '/swipe/live',
    '/swipe/live/[id]',
    '/videochat',
    '/videochat/contacts',
    '/videochat/gay-video-chat',
    '/videochat/random-video-chat',
    '/videochat/room',
    '/videochat/safe-video-chat',
  ],
  chats: [
    '/chats',
    '/cruising/messages',
    '/cruising/messages/[id]',
    '/cruising/messages/[id]/call',
    '/swipe/matches',
    '/swipe/matches/[id]',
    '/swipe/matches/[id]/call',
  ],
  // A person's own profile, the settings, the rules and the legal pages, the notifications.
  none: [
    ...['', '/media', '/notifications', '/privacy', '/profile', '/safety', '/verification'].map(
      (path) => `/cruising/me${path}`,
    ),
    ...['/blocked', '', '/notifications', '/privacy', '/profile', '/search', '/verification'].map(
      (path) => `/swipe/me${path}`,
    ),
    ...['/blocked', '', '/notifications', '/privacy', '/profile', '/search', '/verification'].map(
      (path) => `/videochat/me${path}`,
    ),
    ...['notifications', 'privacy-policy', 'rules', 'takedown', 'terms-of-use'].flatMap((path) => [
      `/cruising/${path}`,
      `/swipe/${path}`,
    ]),
    '/swipe/archive',
    '/swipe/archive/[id]',
    '/swipe/highlight/[id]',
    '/swipe/my-flashes',
    '/swipe/notices',
    '/swipe/photos',
    '/swipe/recordings',
    '/swipe/recordings/[id]',
    '/videochat/notifications',
    '/videochat/rules',
    '/videochat/settings',
  ],
};

describe('the entry a page marks', () => {
  it('is decided for every page of the host', () => {
    const all = [
      ...WEBAPPS.flatMap((app) => pages(join(APP_DIR, app), `/${app}`)),
      ...pages(join(APP_DIR, '(shell)'), ''),
    ];
    expect(all.toSorted()).toEqual(Object.values(MARKED).flat().toSorted());
  });

  it.each(Object.entries(MARKED))('%s', (entry, paths) => {
    for (const path of paths) {
      const address = path.replace(/\[\w+\]/g, 'some-one');
      expect(shellCurrent(address)?.id ?? 'none', path).toBe(entry);
      if (address !== '/') expect(shellCurrent(`${address}/`)?.id ?? 'none', path).toBe(entry);
    }
  });

  it('says `page` only on the entry’s own page and `true` inside it', () => {
    for (const entry of SHELL_ENTRIES) {
      expect(shellCurrent(entry.href)).toEqual({ id: entry.id, at: 'page' });
    }
    expect(shellCurrent('/cruising/spots/a-place')).toEqual({ id: 'map', at: 'true' });
    expect(shellCurrent('/swipe/matches/1')).toEqual({ id: 'chats', at: 'true' });
    expect(shellCurrent('/videochat/room')).toEqual({ id: 'live', at: 'true' });
  });

  it('takes no name that only starts like a page for it', () => {
    for (const path of ['/swipe/decks', '/cruising/mapa', '/chatsy', '/videochat/roomy', '/']) {
      expect(shellCurrent(path), path).toBeNull();
    }
  });
});

describe('the count of Chats', () => {
  const page = (items: number, nextCursor: string | null = null) => ({
    items: Array.from({ length: items }, () => ({})),
    nextCursor,
  });

  it('counts the conversations of one page, and says there are more', () => {
    expect(chatsUnread(page(0))).toBe(0);
    expect(chatsUnread(page(3))).toBe(3);
    expect(chatsUnread(page(CHATS_COUNT_MAX))).toBe(CHATS_COUNT_MAX);
    expect(chatsUnread(page(CHATS_COUNT_MAX, 'next'))).toBe(CHATS_COUNT_MAX + 1);
  });

  it('shows nothing for zero or for what is not a count', () => {
    for (const value of [0, -1, 1.5, Number.NaN, null, undefined, '3']) {
      expect(chatsBadge(value), String(value)).toBeNull();
    }
    expect(chatsBadge(50)).toEqual({ text: '50', capped: false });
    expect(chatsBadge(51)).toEqual({ text: '50+', capped: true });
  });
});
