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

/** What each section's own Client Components add, given by its layout. */
export const APP_NAMESPACES = {
  admin: ['CruisingSpotImport'],
  cruising: [
    'Cruising.chat',
    'Cruising.install',
    'Cruising.map',
    'Cruising.media',
    'Cruising.push',
    'Cruising.report',
    'Cruising.rooms',
    'Cruising.search',
    'Cruising.tags',
    'Cruising.tour',
    'Cruising.types',
    'Cruising.verification',
    'Cruising.verified',
    'Notifications',
  ],
  // The deck and the profiles show the interests of the video chat; the rest of it is its own.
  swipe: ['Swipe', 'Videochat.interests', 'Notifications'],
  /** The composer's page hands the composer alone its words, and the parts of Swipe's it reuses. */
  swipeCompose: ['FlashComposer', 'Swipe.flash.errors', 'Swipe.flash.form', 'Swipe.upload'],
  // The verification page reuses Swipe's photo upload.
  videochat: ['Videochat', 'Swipe.upload', 'Notifications'],
} as const;
