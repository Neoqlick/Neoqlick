/**
 * The account's "Your profiles" block (design "My profile", version 3): one card per app the
 * person entered, with the addresses of today's edit pages and, where the app has a profile
 * address, a link to it. Pure (no `server-only`, no env): the page gives the origins.
 */
import { siteLocale } from '@/i18n/routing';
import type { AccountApp } from '@/lib/api/types';
import { PROFILE_ROUTES, profileName } from '@/lib/profile-address';

/** The apps with a profile of their own, in the order the account lists them. */
export const PROFILE_APPS = ['cruising', 'swipe', 'videochat'] as const;
export type ProfileApp = (typeof PROFILE_APPS)[number];

/** Where each app edits a profile today (later pull requests move them; this is the one place). */
export const EDIT_PATHS: Readonly<Record<ProfileApp, string>> = {
  cruising: '/me',
  swipe: '/photos',
  videochat: '/settings',
};

export type ProfileCard = {
  app: ProfileApp;
  editHref: string;
  /** The profile's short address, or null: the app has none, or the username has no such address. */
  seeHref: string | null;
};

export type OtherApp = { app: ProfileApp; href: string };

/** The language of an app's pages: Cruising speaks all six, the others English and Spanish. */
export function appLocaleFor(app: ProfileApp, locale: string): string {
  return app === 'cruising' ? locale : siteLocale(locale);
}

export function profileCards({
  apps,
  username,
  locale,
  pageUrl,
  originOf,
}: {
  apps: readonly Pick<AccountApp, 'app'>[];
  username: string | null;
  locale: string;
  /** `webappUrl`: the absolute address of an app's page. */
  pageUrl: (app: ProfileApp, locale: string, path?: string) => string;
  /** `webappOrigin`: the app's origin, for the short profile address. */
  originOf: (app: ProfileApp) => string;
}): { entered: ProfileCard[]; others: OtherApp[] } {
  const used = new Set<string>(apps.map((item) => item.app));
  const name = username ? profileName(username) : null;
  const entered: ProfileCard[] = [];
  const others: OtherApp[] = [];
  for (const app of PROFILE_APPS) {
    const appLocale = appLocaleFor(app, locale);
    if (!used.has(app)) {
      others.push({ app, href: pageUrl(app, appLocale) });
      continue;
    }
    entered.push({
      app,
      editHref: pageUrl(app, appLocale, EDIT_PATHS[app]),
      seeHref: name && PROFILE_ROUTES[app] ? `${originOf(app)}/${name}` : null,
    });
  }
  return { entered, others };
}
