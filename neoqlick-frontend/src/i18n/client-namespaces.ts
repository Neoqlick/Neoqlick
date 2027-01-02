/**
 * What Client Components read (`useTranslations` in a 'use client' file, or a `namespace` prop they
 * receive), as a namespace or `Namespace.part` (a dotted path hands only that part). Every page's
 * HTML carries the messages handed to the client, so a host hands its Client Components the
 * paths they read and no more, never the whole catalogue (~225 KB, mostly server-rendered text).
 * `client-messages-per-host.test.ts` reads the components reachable from each host's pages and
 * fails on a path that is read and not handed, and on one that is handed and not read.
 */
export const BASE_CLIENT_NAMESPACES = [
  'Account.avatar',
  'Account.username',
  'AppSwitcher',
  'Common',
  'Error',
  'LocaleSwitcher',
] as const;

/**
 * The base of the app host: no text of it names an app, because it is in the HTML of Chats, whose
 * page never tells a person of one app about another (`AppSwitcher` and `Account.username` name all
 * three). The apps' own layouts hand the whole base below it.
 */
export const SHELL_BASE_NAMESPACES = ['Common', 'Error', 'LocaleSwitcher'] as const;

/**
 * What the frame of the app host adds for its own header: the bar's words and the bell's, and
 * nothing of Chats (whose texts are told apart by app).
 */
export const SHELL_NAMESPACES = [
  'Shell.label',
  'Shell.entries',
  'Shell.unread',
  'Shell.unreadMany',
  'Shell.leaveBusy',
  'Shell.create',
  'Notifications.bell',
  'Notifications.bellUnread',
  'Notifications.bellMany',
  'Notifications.newAnnouncement',
] as const;

/** What each section's own Client Components add, given by its layout. */
export const APP_NAMESPACES = {
  admin: ['CruisingSpotImport'],
  cruising: [
    'Calls',
    'Cruising.chat',
    'Cruising.install',
    'Cruising.map',
    'Cruising.media',
    'Cruising.osm',
    'Cruising.push',
    'Cruising.report',
    'Cruising.rooms',
    'Cruising.search',
    'Cruising.tags',
    'Cruising.tour',
    'Cruising.types',
    'Cruising.verified',
    'Notifications',
  ],
  // The deck and the profiles show the interests of the video chat; the rest of it is its own.
  swipe: ['Calls', 'Swipe', 'Videochat.interests', 'Notifications'],
  /** The composer's page hands the composer alone its words, and the parts of Swipe's it reuses. */
  swipeCompose: ['FlashComposer', 'Swipe.flash.errors', 'Swipe.flash.form', 'Swipe.upload'],
  videochat: ['Videochat', 'Notifications'],
} as const;
