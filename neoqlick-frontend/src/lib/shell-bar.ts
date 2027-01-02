/**
 * The bar of the app host (app.neoqlick.com): its five entries, which one a page belongs to, and
 * the three actions of Create. Pure data and functions (no `server-only`), shared by the server,
 * the bar and the tests. The entries are the same for everyone: nothing here takes a person or the
 * apps they have entered.
 */
import type { IconName } from '@/components/ui/icons';

export const SHELL_ENTRIES = [
  { id: 'discover', href: '/swipe/deck', icon: 'swipe' },
  { id: 'map', href: '/cruising/map', icon: 'spot' },
  { id: 'create', href: '/create', icon: 'plus' },
  { id: 'live', href: '/videochat', icon: 'video' },
  { id: 'chats', href: '/chats', icon: 'chat' },
] as const satisfies readonly { id: string; href: string; icon: IconName }[];

export type ShellEntry = (typeof SHELL_ENTRIES)[number]['id'];

/** What Create offers, each on its app's own page, which shows its entry to who has not entered. */
export const CREATE_ACTIONS = [
  { id: 'flash', href: '/swipe/create', icon: 'image' },
  { id: 'live', href: '/swipe/live/go', icon: 'video' },
  { id: 'place', href: '/cruising/new', icon: 'spot' },
] as const satisfies readonly { id: string; href: string; icon: IconName }[];

/** The Lives list, linked from the page the Live entry opens. */
export const LIVES_HREF = '/swipe/live';
/** The conversations of every app the person has entered. */
export const CHATS_HREF = '/chats';

/**
 * The entry each folder of the host belongs to, the longest one that holds the page first. A page
 * under none (a profile, the settings, the rules, the notifications, one's own archive) marks no
 * entry. A test reads the page folders and fails on one that has not been thought about.
 */
const SECTIONS: readonly [string, ShellEntry][] = [
  ['/swipe/live/go', 'create'],
  ['/swipe/create', 'create'],
  ['/cruising/new', 'create'],
  ['/create', 'create'],
  ['/swipe/live', 'live'],
  ['/videochat/room', 'live'],
  ['/videochat/contacts', 'live'],
  ['/videochat/random-video-chat', 'live'],
  ['/videochat/safe-video-chat', 'live'],
  ['/videochat/gay-video-chat', 'live'],
  ['/swipe/matches', 'chats'],
  ['/cruising/messages', 'chats'],
  ['/chats', 'chats'],
  ['/swipe/deck', 'discover'],
  ['/swipe/now', 'discover'],
  ['/swipe/people', 'discover'],
  ['/swipe/flash', 'discover'],
  ['/swipe/place', 'discover'],
  ['/cruising/map', 'map'],
  ['/cruising/places', 'map'],
  ['/cruising/spots', 'map'],
  ['/cruising/health', 'map'],
  ['/cruising/meetups', 'map'],
  ['/cruising/rooms', 'map'],
  ['/cruising/trips', 'map'],
  ['/cruising/favorites', 'map'],
  ['/cruising/my-spots', 'map'],
  ['/cruising/members', 'map'],
];

/** The apps' own homes, which hold every other page of theirs and so match only themselves. */
const HOMES: Readonly<Record<string, ShellEntry>> = {
  '/swipe': 'discover',
  '/cruising': 'map',
  '/videochat': 'live',
};

/**
 * The entry a page (its address without the language) belongs to, with how `aria-current` says it:
 * `page` on the entry's own page, `true` on a page inside it. Null for a page of no entry.
 */
export function shellCurrent(pathname: string): { id: ShellEntry; at: 'page' | 'true' } | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  const id =
    HOMES[path] ??
    SECTIONS.find(([section]) => path === section || path.startsWith(`${section}/`))?.[1];
  if (!id) return null;
  const own = SHELL_ENTRIES.some((entry) => entry.id === id && entry.href === path);
  return { id, at: own ? 'page' : 'true' };
}

/** Conversations counted at most: one page of the API's list. */
export const CHATS_COUNT_MAX = 50;

/**
 * How many conversations have something unread, from a page of `GET /inbox?unread=true`: past the
 * page's length it is one more than `CHATS_COUNT_MAX`, which is shown as "50+".
 */
export function chatsUnread(page: { items: readonly unknown[]; nextCursor: string | null }) {
  return page.nextCursor ? CHATS_COUNT_MAX + 1 : Math.min(page.items.length, CHATS_COUNT_MAX);
}

/** The count as shown on the bar, or null for nothing to show (zero, or not a count). */
export function chatsBadge(unread: unknown): { text: string; capped: boolean } | null {
  if (typeof unread !== 'number' || !Number.isInteger(unread) || unread <= 0) return null;
  return unread > CHATS_COUNT_MAX
    ? { text: `${CHATS_COUNT_MAX}+`, capped: true }
    : { text: String(unread), capped: false };
}
