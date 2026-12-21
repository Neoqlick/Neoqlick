import { describe, expect, it } from 'vitest';
import en from '../messages/en.json';
import {
  accountSettingsHref,
  accountSiteOrigin,
  appFooter,
  cardAccountLinks,
  cruisingMenu,
  isCurrentPath,
  shellMenu,
  swipeMenu,
  videochatMenu,
  type AppMenuConfig,
} from './app-menus';
import { WEBAPPS, type Webapp } from './webapps';

/** Section id → item ids, the shape the drawer shows. */
function shape(config: AppMenuConfig) {
  return Object.fromEntries(
    config.sections.map((section) => [section.id, section.items.map((item) => item.id)]),
  );
}

/** Every message key a configuration uses. */
function labels(config: AppMenuConfig): string[] {
  return [
    ...config.sections.flatMap((section) => [
      section.heading,
      ...section.items.map((item) => item.label),
    ]),
    ...config.footer.map((item) => item.label),
    ...(config.profile ? [config.profile.label] : []),
  ];
}

function message(key: string): unknown {
  let node: unknown = en;
  for (const part of key.split('.')) {
    node = typeof node === 'object' && node ? (node as Record<string, unknown>)[part] : undefined;
  }
  return node;
}

describe('cruisingMenu', () => {
  it('shows a visitor only the public pages', () => {
    const menu = cruisingMenu('es', { signedIn: false });
    expect(shape(menu)).toEqual({ discover: ['map', 'places', 'health'], me: ['propose'] });
    expect(menu.footer.map((item) => item.id)).toEqual(['rules']);
    expect(menu.signInHref).toBe('/login?next=%2Fes%2Fcruising%2Fmap');
  });

  it('adds My spots once signed in, before entering', () => {
    expect(shape(cruisingMenu('en', { signedIn: true, entered: false }))).toEqual({
      discover: ['map', 'places', 'health'],
      me: ['my-spots', 'propose'],
    });
  });

  it('gives an entered member every group', () => {
    expect(shape(cruisingMenu('en', { signedIn: true, entered: true }))).toEqual({
      discover: ['map', 'places', 'meetups', 'health'],
      community: ['messages', 'rooms', 'favorites', 'trips', 'notifications'],
      // The profile is on the user card now, not in the list.
      me: ['my-spots', 'propose'],
    });
  });

  it('keeps every link the header had', () => {
    const hrefs = cruisingMenu('en', { signedIn: true, entered: true }).sections.flatMap(
      (section) => section.items.map((item) => item.href),
    );
    for (const href of [
      '/cruising/map',
      '/cruising/places',
      '/cruising/health',
      '/cruising/new',
      '/cruising/my-spots',
      '/cruising/favorites',
      '/cruising/meetups',
      '/cruising/rooms',
      '/cruising/messages',
    ]) {
      expect(hrefs).toContain(href);
    }
  });
});

describe('the other apps', () => {
  it('Swipe: the deck, matches and my profile only when signed in', () => {
    expect(shape(swipeMenu('es', { signedIn: false }))).toEqual({});
    expect(shape(swipeMenu('es', { signedIn: true }))).toEqual({
      swipe: ['deck', 'matches', 'me'],
    });
    expect(swipeMenu('es', { signedIn: false }).signInHref).toBe(
      '/login?next=%2Fes%2Fswipe%2Fdeck',
    );
  });

  it('Videochat: contacts and profile only when signed in, rules always', () => {
    expect(shape(videochatMenu('en', { signedIn: false }))).toEqual({ videochat: ['home'] });
    expect(shape(videochatMenu('en', { signedIn: true }))).toEqual({
      videochat: ['home', 'contacts', 'me'],
    });
    expect(shape(videochatMenu('en', { signedIn: true, entered: true }))).toEqual({
      videochat: ['home', 'room', 'contacts', 'me'],
    });
    expect(videochatMenu('en', { signedIn: false }).footer.map((item) => item.href)).toEqual([
      '/videochat/rules',
    ]);
  });

  it('only uses messages that exist', () => {
    const configs = [
      cruisingMenu('en', { signedIn: true, entered: true }),
      swipeMenu('en', { signedIn: true }),
      videochatMenu('en', { signedIn: true }),
    ];
    for (const key of configs.flatMap(labels)) expect(typeof message(key), key).toBe('string');
  });
});

describe('the header links (from 64rem)', () => {
  const ids = (config: AppMenuConfig) => config.main.map((item) => item.id);

  it('Cruising: the public pages for a visitor, the community once entered', () => {
    expect(ids(cruisingMenu('en', { signedIn: false }))).toEqual(['map', 'places']);
    expect(ids(cruisingMenu('en', { signedIn: true, entered: false }))).toEqual(['map', 'places']);
    expect(ids(cruisingMenu('en', { signedIn: true, entered: true }))).toEqual([
      'map',
      'places',
      'meetups',
      'messages',
    ]);
  });

  it('Swipe: nothing for a visitor, the deck before entering, everything once entered', () => {
    expect(ids(swipeMenu('en', { signedIn: false }))).toEqual([]);
    expect(ids(swipeMenu('en', { signedIn: true, entered: false }))).toEqual(['deck']);
    expect(ids(swipeMenu('en', { signedIn: true, entered: true }))).toEqual([
      'deck',
      'now',
      'live',
      'create',
      'matches',
    ]);
  });

  it('Videochat: nothing for a visitor, Home before entering, room, contacts and profile after', () => {
    expect(ids(videochatMenu('en', { signedIn: false }))).toEqual([]);
    expect(ids(videochatMenu('en', { signedIn: true, entered: false }))).toEqual(['home']);
    expect(ids(videochatMenu('en', { signedIn: true, entered: true }))).toEqual([
      'room',
      'contacts',
      'me',
    ]);
  });

  it('never offer signing in or up (the drawer and the landing do)', () => {
    for (const config of [
      cruisingMenu('en', { signedIn: false }),
      swipeMenu('en', { signedIn: false }),
      videochatMenu('en', { signedIn: false }),
    ]) {
      for (const item of config.main) {
        expect([config.signInHref, config.registerHref]).not.toContain(item.href);
      }
    }
  });

  it('are always links of the drawer too, with messages that exist', () => {
    const states = [{ signedIn: false }, { signedIn: true }, { signedIn: true, entered: true }];
    for (const config of states.flatMap((state) => [
      cruisingMenu('en', state),
      swipeMenu('en', state),
      videochatMenu('en', state),
    ])) {
      const drawer = config.sections.flatMap((section) => section.items);
      for (const item of config.main) {
        expect(drawer).toContainEqual(item);
        expect(typeof message(item.label), item.label).toBe('string');
      }
    }
  });
});

describe('the user card', () => {
  const profile = (config: AppMenuConfig) =>
    config.profile ? [config.profile.href, config.profile.label] : null;

  it('signed out: no profile, sign in and sign up', () => {
    for (const config of [
      cruisingMenu('es', { signedIn: false }),
      swipeMenu('es', { signedIn: false }),
      videochatMenu('es', { signedIn: false }),
    ]) {
      expect(config.profile).toBeNull();
      expect(config.registerHref).toMatch(/^\/register\?next=%2Fes%2F/);
      expect(config.signInHref).toMatch(/^\/login\?next=/);
    }
  });

  it('the 18+ apps: the entry screen before entering, the profile after', () => {
    const before = { signedIn: true, entered: false };
    const after = { signedIn: true, entered: true };
    expect(profile(cruisingMenu('es', before))).toEqual([
      '/cruising/me',
      'AppMenu.card.completeProfile',
    ]);
    expect(profile(cruisingMenu('es', after))).toEqual(['/cruising/me', 'AppMenu.card.profile']);
    expect(profile(swipeMenu('es', before))).toEqual([
      '/swipe/deck',
      'AppMenu.card.completeProfile',
    ]);
    expect(profile(swipeMenu('es', after))).toEqual(['/swipe/me', 'AppMenu.card.profile']);
    expect(profile(videochatMenu('es', before))).toEqual([
      '/videochat/room',
      'AppMenu.card.completeProfile',
    ]);
    expect(profile(videochatMenu('es', after))).toEqual(['/videochat/me', 'AppMenu.card.profile']);
    expect(JSON.stringify(videochatMenu('es', after))).not.toContain('/videochat/settings');
  });

  it('My account: the account site when it is on, else the app’s own account pages', () => {
    const site = 'https://neoqlick.com';
    expect(accountSettingsHref('es', null)).toBe('/es/account');
    const origin = accountSiteOrigin(site, 'true');
    expect(origin).toBe('https://account.neoqlick.com');
    expect(accountSettingsHref('fr', origin)).toBe('https://account.neoqlick.com/fr');
    expect(accountSiteOrigin('https://www.neoqlick.com', 'true')).toBe(
      'https://account.neoqlick.com',
    );
    expect(accountSiteOrigin(site, 'true', 'https://id.example.com/')).toBe(
      'https://id.example.com',
    );
    expect(accountSiteOrigin(site, undefined)).toBeNull();
    expect(accountSiteOrigin(site, 'false')).toBeNull();
  });

  it('only uses messages that exist', () => {
    const configs = [
      cruisingMenu('en', { signedIn: true, entered: true }),
      swipeMenu('en', { signedIn: true }),
      videochatMenu('en', { signedIn: true }),
    ];
    for (const key of configs.flatMap(labels)) expect(typeof message(key), key).toBe('string');
  });
});

describe('isCurrentPath', () => {
  it('matches the route on the main host and the short address on the app host', () => {
    expect(isCurrentPath('/cruising/map', '/cruising/map', 'cruising')).toBe(true);
    expect(isCurrentPath('/map', '/cruising/map', 'cruising')).toBe(true);
    expect(isCurrentPath('/map/', '/cruising/map', 'cruising')).toBe(true);
    expect(isCurrentPath('/places', '/cruising/map', 'cruising')).toBe(false);
  });

  it('marks a section for the pages under it', () => {
    expect(isCurrentPath('/messages/abc', '/cruising/messages', 'cruising')).toBe(true);
    expect(isCurrentPath('/cruising/places/es/madrid', '/cruising/places', 'cruising')).toBe(true);
    expect(isCurrentPath('/messagesx', '/cruising/messages', 'cruising')).toBe(false);
  });

  it("marks the app's home only on the home itself", () => {
    expect(isCurrentPath('/', '/videochat', 'videochat')).toBe(true);
    expect(isCurrentPath('/videochat', '/videochat', 'videochat')).toBe(true);
    expect(isCurrentPath('/contacts', '/videochat', 'videochat')).toBe(false);
    expect(isCurrentPath('/videochat/contacts', '/videochat', 'videochat')).toBe(false);
  });

  it('never marks an outside link', () => {
    expect(isCurrentPath('/docs', 'https://docs.example.com/docs', 'swipe')).toBe(false);
  });
});

describe('appFooter', () => {
  const site = { locale: 'es', siteUrl: 'https://neoqlick.com/', legal: true };
  const ids = (app: Webapp, context = site) => appFooter(app, context).map((item) => item.id);

  it('gives Cruising and Swipe their own legal pages and the contact address', () => {
    expect(ids('cruising')).toEqual(['takedown', 'rules', 'terms', 'privacy', 'contact']);
    const swipe = appFooter('swipe', site);
    expect(swipe.map((item) => item.href)).toEqual([
      '/swipe/takedown',
      '/swipe/rules',
      '/swipe/terms-of-use',
      '/swipe/privacy-policy',
      'mailto:hello@neoqlick.com',
    ]);
    expect(swipe.filter((item) => item.external).map((item) => item.id)).toEqual(['contact']);
  });

  it("links Videochat to the portal's legal pages and the contact address", () => {
    expect(ids('videochat')).toEqual(['rules', 'terms', 'privacy', 'contact']);
    const videochat = appFooter('videochat', { ...site, locale: 'en' });
    expect(videochat.slice(1).map((item) => item.href)).toEqual([
      'https://neoqlick.com/en/terms',
      'https://neoqlick.com/en/privacy',
      'mailto:hello@neoqlick.com',
    ]);
    expect(videochat.slice(1).every((item) => item.external)).toBe(true);
  });

  it("leaves out the portal's legal pages when they don't exist", () => {
    const noLegal = { ...site, legal: false };
    expect(ids('videochat', noLegal)).toEqual(['rules', 'contact']);
    // The apps' own legal pages are always there.
    expect(ids('cruising', noLegal)).toHaveLength(5);
  });

  it("links the portal in the visitor's language (it speaks all six)", () => {
    const terms = appFooter('videochat', { ...site, locale: 'de' }).find(
      (item) => item.id === 'terms',
    );
    expect(terms?.href).toBe('https://neoqlick.com/de/terms');
  });

  it('only uses messages that exist', () => {
    for (const app of WEBAPPS) {
      for (const item of appFooter(app, site)) {
        expect(typeof message(item.label), item.label).toBe('string');
      }
    }
    for (const key of ['label', 'copyright']) {
      expect(typeof message(`AppMenu.footer.${key}`), key).toBe('string');
    }
  });
});

describe('the user card’s signed-out buttons', () => {
  it('puts sign-up first on the apps that need an account, sign-in first on Cruising', () => {
    const order = (app: Webapp, config: AppMenuConfig) =>
      cardAccountLinks(app, config).map((link) => link.id);
    expect(order('swipe', swipeMenu('en', { signedIn: false }))).toEqual(['register', 'signIn']);
    expect(order('videochat', videochatMenu('en', { signedIn: false }))).toEqual([
      'register',
      'signIn',
    ]);
    expect(order('cruising', cruisingMenu('en', { signedIn: false }))).toEqual([
      'signIn',
      'register',
    ]);
  });

  it('brings the person back to the app after signing up, like after signing in', () => {
    const links = cardAccountLinks('swipe', swipeMenu('es', { signedIn: false }));
    expect(links.find((link) => link.id === 'register')?.href).toBe(
      '/register?next=%2Fes%2Fswipe%2Fdeck',
    );
  });
});

describe('the menu of the app host', () => {
  const context = { locale: 'es', siteUrl: 'https://neoqlick.com', legal: true };
  const inside = { signedIn: true, entered: true };
  const hrefs = (config: AppMenuConfig) => [
    ...config.sections.flatMap((section) => section.items.map((item) => item.href)),
    ...config.footer.map((item) => item.href),
  ];

  it('keeps what the bar does not cover, for the page’s app', () => {
    expect(shape(shellMenu('cruising', inside, context))).toEqual({
      discover: ['places', 'meetups', 'health'],
      community: ['rooms', 'favorites', 'trips', 'notifications'],
      me: ['my-spots'],
    });
    expect(shape(shellMenu('swipe', inside, context))).toEqual({ swipe: ['now', 'me'] });
    expect(shape(shellMenu('videochat', inside, context))).toEqual({
      videochat: ['room', 'contacts', 'me'],
    });
    // Before entering an app there is less of it, and a section with nothing is not drawn.
    expect(shape(shellMenu('swipe', { signedIn: true }, context))).toEqual({ swipe: ['me'] });
  });

  it('has the links of the footers: the rules, the terms, privacy, the contact and the portal', () => {
    const footer = (app: Webapp) => shellMenu(app, inside, context).footer.map((item) => item.href);
    for (const app of ['cruising', 'swipe'] as const) {
      expect(footer(app)).toEqual([
        `/${app}/takedown`,
        `/${app}/rules`,
        `/${app}/terms-of-use`,
        `/${app}/privacy-policy`,
        'mailto:hello@neoqlick.com',
        'https://neoqlick.com/es',
      ]);
    }
    expect(footer('videochat')).toEqual([
      '/videochat/rules',
      'https://neoqlick.com/es/terms',
      'https://neoqlick.com/es/privacy',
      'mailto:hello@neoqlick.com',
      'https://neoqlick.com/es',
    ]);
  });

  it('names no app on a page of none, and has its legal links only when they exist', () => {
    const menu = shellMenu(null, inside, context);
    expect(menu.sections).toEqual([]);
    expect(menu.profile).toBeNull();
    expect(hrefs(menu)).toEqual([
      'https://neoqlick.com/es/terms',
      'https://neoqlick.com/es/privacy',
      'mailto:hello@neoqlick.com',
      'https://neoqlick.com/es',
    ]);
    expect(JSON.stringify(menu)).not.toMatch(/cruising|swipe|videochat/i);
    expect(hrefs(shellMenu(null, inside, { ...context, legal: false }))).toHaveLength(2);
  });

  it('has nothing for the header or a second bar, and only messages that exist', () => {
    for (const app of [...WEBAPPS, null]) {
      const menu = shellMenu(app, inside, context);
      expect(menu.main).toEqual([]);
      expect(menu.tabs ?? []).toEqual([]);
      for (const key of labels(menu)) expect(typeof message(key), key).toBe('string');
    }
  });
});
