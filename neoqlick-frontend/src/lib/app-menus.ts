import { CONTACT_EMAIL } from './brand';
import { appHref, type Webapp } from './webapps';

/**
 * The web apps' menu drawer: each app's grouped links, as pure
 * builders fed by the layout's state. Labels are message keys (full paths, resolved on the
 * server); hrefs are the app's routes (`/cruising/map`), which `Link` shortens on the app's host.
 */

export type AppMenuItem = {
  id: string;
  href: string;
  /** Full message key, e.g. `Cruising.nav.map`. */
  label: string;
  /** An absolute URL outside the app (a plain `<a>`, never marked as the current page). */
  external?: boolean;
  /** `false` on the links that lead to Flash or Now: never prefetched. */
  prefetch?: false;
};

export type AppMenuSection = {
  id: string;
  /** Full message key of the small uppercase heading. */
  heading: string;
  items: AppMenuItem[];
};

export type AppMenuConfig = {
  sections: AppMenuSection[];
  /**
   * The few links the header shows from 64rem (taken from `sections`, in this order; a link only
   * appears when it is visible there). Never signing in or up: those are the drawer's and the
   * landing's. The drawer keeps every link.
   */
  main: AppMenuItem[];
  /**
   * Swipe's bottom bar under 64rem: the app's tabs, drawn once the person has entered Swipe.
   * Empty (or absent) means no bar at all.
   */
  tabs?: AppMenuItem[];
  /** Links in the footer, before the language switcher (the rules). */
  footer: AppMenuItem[];
  /** Where "Sign in" goes when signed out (`/login?next=…`). */
  signInHref: string;
  /** Where "Create account" goes when signed out. */
  registerHref: string;
  /**
   * The user card's profile button when signed in: the app's own profile page once the person
   * has entered the app ("My profile"), else its entry screen ("Complete your profile"). Null
   * when signed out or when the app has no profile of its own (Meetings, Citas).
   */
  profile: AppMenuItem | null;
};

/**
 * Who is looking: signed in at all, and (Cruising, Swipe, Videochat) entered as a member who isn't
 * suspended and has a profile.
 */
export type MenuState = {
  signedIn: boolean;
  entered?: boolean;
};

type Entry = AppMenuItem & { when?: boolean };

/** The visible items: an entry with `when: false` is left out, the rest lose `when`. */
function items(...entries: Entry[]): AppMenuItem[] {
  return entries.filter((entry) => entry.when !== false).map(({ when: _when, ...item }) => item);
}

/** The header's links: the visible items of `list` named by `ids`, in that order. */
function mainLinks(list: AppMenuSection[], ids: string[]): AppMenuItem[] {
  const all = list.flatMap((section) => section.items);
  return ids.flatMap((id) => all.filter((item) => item.id === id));
}

/** Sections with no visible item are left out. */
function sections(...list: AppMenuSection[]): AppMenuSection[] {
  return list.filter((section) => section.items.length > 0);
}

const signIn = (locale: string, next: string) =>
  `/login?next=${encodeURIComponent(`/${locale}${next}`)}`;

/** The sign-up page, served as it is on every app's host; it brings the person back to `next`. */
const register = (locale: string, next: string) =>
  `/register?next=${encodeURIComponent(`/${locale}${next}`)}`;

/**
 * A signed-out visitor's two buttons on the drawer's card, first one primary: Swipe and Videochat
 * need an account, so signing up comes first; Cruising's map is public, so signing in does.
 */
export function cardAccountLinks(
  app: Webapp,
  config: Pick<AppMenuConfig, 'signInHref' | 'registerHref'>,
): { id: 'register' | 'signIn'; href: string }[] {
  const links = [
    { id: 'register', href: config.registerHref },
    { id: 'signIn', href: config.signInHref },
  ] as const;
  return app === 'cruising' ? links.toReversed() : [...links];
}

/**
 * The card's profile button of an 18+ app: its profile page once entered, else its entry screen
 * (the rules and consent step) under "Complete your profile".
 */
function adultProfile(
  { signedIn, entered = false }: MenuState,
  profileHref: string,
  entryHref: string,
): AppMenuItem | null {
  if (!signedIn) return null;
  return entered
    ? { id: 'profile', href: profileHref, label: 'AppMenu.card.profile' }
    : { id: 'profile', href: entryHref, label: 'AppMenu.card.completeProfile' };
}

export function cruisingMenu(
  locale: string,
  { signedIn, entered = false }: MenuState,
): AppMenuConfig {
  const list = sections(
    {
      id: 'discover',
      heading: 'AppMenu.sections.discover',
      items: items(
        { id: 'map', href: '/cruising/map', label: 'Cruising.nav.map' },
        { id: 'places', href: '/cruising/places', label: 'Cruising.nav.places' },
        {
          id: 'meetups',
          href: '/cruising/meetups',
          label: 'Cruising.nav.meetups',
          when: entered,
        },
        { id: 'health', href: '/cruising/health', label: 'Cruising.nav.health' },
      ),
    },
    {
      id: 'community',
      heading: 'AppMenu.sections.community',
      items: items(
        {
          id: 'messages',
          href: '/cruising/messages',
          label: 'Cruising.nav.messages',
          when: entered,
        },
        { id: 'rooms', href: '/cruising/rooms', label: 'Cruising.nav.rooms', when: entered },
        {
          id: 'favorites',
          href: '/cruising/favorites',
          label: 'Cruising.nav.favorites',
          when: entered,
        },
        { id: 'trips', href: '/cruising/trips', label: 'Cruising.nav.trips', when: entered },
        {
          id: 'notifications',
          href: '/cruising/notifications',
          label: 'Cruising.nav.notifications',
          when: entered,
        },
      ),
    },
    {
      id: 'me',
      heading: 'AppMenu.sections.me',
      items: items(
        {
          id: 'my-spots',
          href: '/cruising/my-spots',
          label: 'Cruising.nav.mySpots',
          when: signedIn,
        },
        { id: 'propose', href: '/cruising/new', label: 'Cruising.nav.propose' },
      ),
    },
  );
  return {
    sections: list,
    // "Propose a spot" is the header's own button, so it is not repeated here.
    main: mainLinks(list, ['map', 'places', 'meetups', 'messages']),
    footer: [{ id: 'rules', href: '/cruising/rules', label: 'Cruising.nav.rules' }],
    signInHref: signIn(locale, '/cruising/map'),
    registerHref: register(locale, '/cruising/map'),
    // `/cruising/me` shows the entry step (date of birth, rules, consent) until it is done.
    profile: adultProfile({ signedIn, entered }, '/cruising/me', '/cruising/me'),
  };
}

export function swipeMenu(locale: string, state: MenuState): AppMenuConfig {
  const { signedIn, entered = false } = state;
  const list = sections({
    id: 'swipe',
    heading: 'Swipe.brand',
    items: items(
      { id: 'deck', href: '/swipe/deck', label: 'Swipe.nav.deck', when: signedIn },
      {
        id: 'now',
        href: '/swipe/now',
        label: 'SwipeTabs.now',
        prefetch: false,
        when: signedIn && entered,
      },
      {
        id: 'live',
        href: '/swipe/live',
        label: 'SwipeTabs.live',
        prefetch: false,
        when: signedIn && entered,
      },
      {
        id: 'create',
        href: '/swipe/create',
        label: 'SwipeTabs.create',
        prefetch: false,
        when: signedIn && entered,
      },
      { id: 'matches', href: '/swipe/matches', label: 'Swipe.nav.matches', when: signedIn },
      { id: 'me', href: '/swipe/me', label: 'Swipe.nav.me', when: signedIn },
    ),
  });
  return {
    sections: list,
    // Matches and my profile need a profile: before entering, only the deck (its entry step). "My
    // profile" lives in the drawer: Create takes its place in the header.
    main: mainLinks(list, entered ? ['deck', 'now', 'live', 'create', 'matches'] : ['deck']),
    // Flash, Now and Live are always on: the bottom bar exists once the person has entered.
    tabs: entered ? mainLinks(list, ['deck', 'now', 'live', 'create', 'matches']) : [],
    footer: [{ id: 'rules', href: '/swipe/rules', label: 'Swipe.nav.rules' }],
    signInHref: signIn(locale, '/swipe/deck'),
    registerHref: register(locale, '/swipe/deck'),
    // The profile is My profile (photos, filters and settings); the deck is the entry step.
    profile: adultProfile(state, '/swipe/me', '/swipe/deck'),
  };
}

export function videochatMenu(locale: string, state: MenuState): AppMenuConfig {
  const { signedIn, entered = false } = state;
  const list = sections({
    id: 'videochat',
    heading: 'Videochat.brand',
    items: items(
      { id: 'home', href: '/videochat', label: 'AppMenu.home' },
      {
        id: 'room',
        href: '/videochat/room',
        label: 'Videochat.roomLink',
        when: entered,
      },
      {
        id: 'contacts',
        href: '/videochat/contacts',
        label: 'Videochat.contactsLink',
        when: signedIn,
      },
      {
        id: 'me',
        href: '/videochat/me',
        label: 'Videochat.meLink',
        when: signedIn,
      },
    ),
  });
  return {
    sections: list,
    // A visitor has no header links; signed in, Home until the person has entered.
    main: signedIn ? mainLinks(list, entered ? ['room', 'contacts', 'me'] : ['home']) : [],
    footer: [{ id: 'rules', href: '/videochat/rules', label: 'Videochat.rulesLink' }],
    signInHref: signIn(locale, '/videochat/room'),
    registerHref: register(locale, '/videochat/room'),
    // The room shows the entry step (18+ and rules) and the profile until they are done.
    profile: adultProfile(state, '/videochat/me', '/videochat/room'),
  };
}

/**
 * Where the card's "My account" goes: the account site (account.neoqlick.com) when it is on
 * (`accountOrigin`), else the account page under `/{locale}/account` of the app's own host.
 */
export function accountSettingsHref(locale: string, accountOrigin: string | null): string {
  if (accountOrigin) return `${accountOrigin.replace(/\/$/, '')}/${locale}`;
  return `/${locale}/account`;
}

/**
 * The account site's origin: `accountUrl` when set, else `account.` next to `siteUrl`
 * (`https://neoqlick.com` → `https://account.neoqlick.com`) while it is switched on
 * (`ACCOUNT_SSO=true`), else null.
 */
export function accountSiteOrigin(
  siteUrl: string,
  sso: string | undefined,
  accountUrl?: string,
): string | null {
  if (sso !== 'true') return null;
  if (accountUrl) return accountUrl.replace(/\/$/, '');
  const url = new URL(siteUrl);
  return `${url.protocol}//account.${url.host.replace(/^www\./, '')}`;
}

/**
 * Whether `href` (an app route) is the page at `pathname` (without the locale, as `usePathname`
 * gives it): on the main host the route itself, on the app's host its short form. The app's home
 * matches only itself; any other link also matches the pages under it.
 */
export function isCurrentPath(pathname: string, href: string, app: Webapp): boolean {
  if (/^https?:/.test(href)) return false;
  const path = href.split(/[?#]/)[0] ?? href;
  const clean = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  const home = path === `/${app}`;
  return [path, appHref(app, path)].some(
    (form) => clean === form || (!home && form !== '/' && clean.startsWith(`${form}/`)),
  );
}

/** What the footer needs besides the app: the portal's address and whether its legal pages exist. */
export type AppFooterContext = {
  locale: string;
  /** The portal's origin (`https://neoqlick.com`). */
  siteUrl: string;
  /** The portal's legal pages exist (`LEGAL_OWNER_NAME` is set). */
  legal: boolean;
};

/**
 * Every web app's footer links: its own pages (takedown, rules, terms) as
 * routes, and the portal's terms, privacy pages and the contact address. The portal's legal pages
 * only when they exist.
 */
export function appFooter(
  app: Webapp,
  { locale, siteUrl, legal }: AppFooterContext,
): AppMenuItem[] {
  const site = `${siteUrl.replace(/\/$/, '')}/${locale}`;
  const onSite = (id: string, path: string, label: string, when = true): Entry => ({
    id,
    href: `${site}${path}`,
    label,
    external: true,
    when,
  });
  const siteTerms = onSite('terms', '/terms', 'AppMenu.footer.terms', legal);
  const sitePrivacy = onSite('privacy', '/privacy', 'AppMenu.footer.privacy', legal);
  // There is no contact form: the contact is the address.
  const contact: Entry = {
    id: 'contact',
    href: `mailto:${CONTACT_EMAIL}`,
    label: 'AppMenu.footer.contact',
    external: true,
  };

  switch (app) {
    case 'cruising':
    case 'swipe': {
      const ns = app === 'cruising' ? 'Cruising' : 'Swipe';
      return items(
        { id: 'takedown', href: `/${app}/takedown`, label: `${ns}.footerTakedown` },
        { id: 'rules', href: `/${app}/rules`, label: `${ns}.nav.rules` },
        { id: 'terms', href: `/${app}/terms-of-use`, label: `${ns}.legal.terms` },
        { id: 'privacy', href: `/${app}/privacy-policy`, label: `${ns}.legal.privacy` },
        contact,
      );
    }
    case 'videochat':
      return items(
        { id: 'rules', href: '/videochat/rules', label: 'Videochat.rulesLink' },
        siteTerms,
        sitePrivacy,
        contact,
      );
  }
}

/** What the bar of the app host already leads to, by app: left out of the menu there. */
const COVERED_BY_THE_BAR: Readonly<Record<Webapp, readonly string[]>> = {
  cruising: ['map', 'messages', 'propose'],
  swipe: ['deck', 'live', 'create', 'matches'],
  videochat: ['home'],
};

/**
 * The menu of the app host: the sections of the page's app without what the bar covers, then what
 * the footers of the other hosts hold (there is none here): the app's rules and legal pages, the
 * contact and the portal. A page of no app (Chats, Create) has no section and names no app: its
 * terms and privacy are the portal's.
 */
export function shellMenu(
  app: Webapp | null,
  state: MenuState,
  context: AppFooterContext,
): AppMenuConfig {
  const { locale, siteUrl, legal } = context;
  const site = `${siteUrl.replace(/\/$/, '')}/${locale}`;
  const portal: AppMenuItem = {
    id: 'portal',
    href: site,
    label: 'AppMenu.footer.portal',
    external: true,
  };
  if (app === null) {
    return {
      sections: [],
      main: [],
      footer: items(
        {
          id: 'terms',
          href: `${site}/terms`,
          label: 'AppMenu.footer.terms',
          external: true,
          when: legal,
        },
        {
          id: 'privacy',
          href: `${site}/privacy`,
          label: 'AppMenu.footer.privacy',
          external: true,
          when: legal,
        },
        {
          id: 'contact',
          href: `mailto:${CONTACT_EMAIL}`,
          label: 'AppMenu.footer.contact',
          external: true,
        },
        portal,
      ),
      signInHref: signIn(locale, '/chats'),
      registerHref: register(locale, '/chats'),
      profile: null,
    };
  }
  const build = { cruising: cruisingMenu, swipe: swipeMenu, videochat: videochatMenu }[app];
  const own = build(locale, state);
  return {
    ...own,
    sections: sections(
      ...own.sections.map((section) => ({
        ...section,
        items: section.items.filter((item) => !COVERED_BY_THE_BAR[app].includes(item.id)),
      })),
    ),
    main: [],
    tabs: [],
    footer: [...appFooter(app, context), portal],
  };
}
