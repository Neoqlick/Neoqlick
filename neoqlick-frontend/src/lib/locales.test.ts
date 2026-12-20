import { describe, expect, it } from 'vitest';
import { SITE_LOCALES, routing } from '@/i18n/routing';
import {
  appLocales,
  intlLocale,
  localeFor,
  localeOf,
  localeCode,
  localeRedirect,
  LOCALE_NAMES,
  requestLocales,
} from './locales';
import { routeWebapp } from './webapps';

describe('languages per host', () => {
  it('writes each language on the switcher’s button in two letters', () => {
    for (const locale of routing.locales.filter((l) => l !== 'pt-br'))
      expect(localeCode(locale)).toBe(locale);
    expect(localeCode('pt-br')).toBe('br');
  });

  it('reads the locale prefix and the section after it', () => {
    expect(localeOf('/fr/map')).toEqual({ locale: 'fr', section: 'map' });
    expect(localeOf('/pt')).toEqual({ locale: 'pt', section: '' });
    expect(localeOf('/pt-br')).toEqual({ locale: 'pt-br', section: '' });
    expect(localeOf('/pt-br/rules')).toEqual({ locale: 'pt-br', section: 'rules' });
    expect(localeOf('/pt-brx/rules')).toBeNull();
    expect(localeOf('/nl/map')).toBeNull();
    expect(localeOf('/france')).toBeNull();
  });

  it('serves the seven languages on every host but the admin’s (two)', () => {
    expect(requestLocales('/de/map', 'cruising')).toEqual(routing.locales);
    expect(requestLocales('/de/cruising/map', null)).toEqual(routing.locales);
    expect(requestLocales('/de/about', null)).toEqual(SITE_LOCALES);
    expect(requestLocales('/de/room', 'videochat')).toEqual(routing.locales);
    expect(requestLocales('/de/deck', 'swipe')).toEqual(routing.locales);
    expect(requestLocales('/de/swipe/deck', null)).toEqual(routing.locales);
    expect(requestLocales('/de/videochat/room', null)).toEqual(routing.locales);
    expect(requestLocales('/de/terms', 'portal')).toEqual(routing.locales);
    expect(requestLocales('/de/security', 'account')).toEqual(routing.locales);
    expect(requestLocales('/de/users', 'admin')).toEqual(SITE_LOCALES);
    expect(appLocales('cruising')).toHaveLength(7);
    expect(appLocales('swipe')).toEqual(routing.locales);
    expect(appLocales('videochat')).toEqual(routing.locales);
    expect(appLocales('admin')).toEqual(['en', 'es']);
    expect(appLocales(null)).toEqual(['en', 'es']);
  });

  it('gives each host the language of the page where it speaks it, English elsewhere', () => {
    expect(localeFor('swipe', 'fr')).toBe('fr');
    expect(localeFor('videochat', 'pt')).toBe('pt');
    expect(localeFor('videochat', 'pt-br')).toBe('pt-br');
    expect(localeFor('admin', 'pt-br')).toBe('en');
    expect(localeFor('cruising', 'de')).toBe('de');
    expect(localeFor('admin', 'it')).toBe('en');
    expect(localeFor('swipe', 'xx')).toBe('en');
  });

  it('sends a language a host does not speak to the same page in English', () => {
    expect(localeRedirect('/fr', null)).toBe('/en');
    expect(localeRedirect('/fr/about', null)).toBe('/en/about');
    expect(localeRedirect('/de/portal/projects/1', null)).toBe('/en/portal/projects/1');
    expect(localeRedirect('/it/admin', null)).toBe('/en/admin');
    expect(localeRedirect('/de/users', 'admin')).toBe('/en/users');
    // The admin host speaks two whatever the path: the app and account sections have no page there.
    expect(localeRedirect('/fr/swipe', 'admin')).toBe('/en/swipe');
    expect(localeRedirect('/de/videochat/stats', 'admin')).toBe('/en/videochat/stats');
    expect(localeRedirect('/it/cruising', 'admin')).toBe('/en/cruising');
    expect(localeRedirect('/pt/account', 'admin')).toBe('/en/account');
    expect(localeRedirect('/pt-br/account', 'admin')).toBe('/en/account');
    expect(localeRedirect('/pt-br/users', 'admin')).toBe('/en/users');
  });

  it("leaves Cruising's languages on Cruising, and the other hosts' two languages", () => {
    for (const path of ['/fr', '/de/map', '/it/spots/x', '/pt/login', '/fr/rules']) {
      expect(localeRedirect(path, 'cruising')).toBeNull();
    }
    // The main host sends these to Cruising's host, in the same language.
    expect(localeRedirect('/fr/cruising/map', null)).toBeNull();
    expect(localeRedirect('/es/about', null)).toBeNull();
    expect(localeRedirect('/en/room', 'videochat')).toBeNull();
    expect(localeRedirect('/pt/room', 'videochat')).toBeNull();
    expect(localeRedirect('/pt/deck', 'swipe')).toBeNull();
    expect(localeRedirect('/pt-br/deck', 'swipe')).toBeNull();
    expect(localeRedirect('/pt-br/room', 'videochat')).toBeNull();
    expect(localeRedirect('/fr/swipe/deck', null)).toBeNull();
    expect(localeRedirect('/about', null)).toBeNull();
  });

  it("keeps the language crossing to Cruising's host and drops it leaving it", () => {
    expect(routeWebapp('/fr/cruising/map', 'neoqlick.com', 'https:')).toEqual({
      action: 'redirect',
      to: 'https://cruising.neoqlick.com/fr/map',
    });
    expect(routeWebapp('/de/map', 'cruising.neoqlick.com', 'https:')).toEqual({
      action: 'rewrite',
      to: '/de/cruising/map',
    });
    expect(routeWebapp('/it/cruising/map', 'cruising.neoqlick.com', 'https:')).toEqual({
      action: 'redirect',
      to: '/it/map',
    });
    // The portal and the apps speak six languages; the admin only English and Spanish.
    expect(routeWebapp('/fr/terms', 'cruising.neoqlick.com', 'https:')).toEqual({
      action: 'redirect',
      to: 'https://neoqlick.com/fr/terms',
    });
    expect(routeWebapp('/fr/admin', 'cruising.neoqlick.com', 'https:')).toEqual({
      action: 'redirect',
      to: 'https://neoqlick.com/en/admin',
    });
    expect(routeWebapp('/pt/swipe', 'cruising.neoqlick.com', 'https:')).toEqual({
      action: 'redirect',
      to: 'https://neoqlick.com/pt/swipe',
    });
    expect(routeWebapp('/es/terms', 'cruising.neoqlick.com', 'https:')).toEqual({
      action: 'redirect',
      to: 'https://neoqlick.com/es/terms',
    });
    // Sign-in pages are shared: served on Cruising's host in its language.
    expect(routeWebapp('/fr/login', 'cruising.neoqlick.com', 'https:')).toEqual({
      action: 'pass',
    });
  });

  it('names each language by its own name and formats dates in it', () => {
    expect(Object.keys(LOCALE_NAMES)).toEqual([...routing.locales]);
    expect(LOCALE_NAMES.de).toBe('Deutsch');
    expect(intlLocale('pt')).toBe('pt-PT');
    expect(intlLocale('en')).toBe('en-GB');
    expect(intlLocale('xx')).toBe('en-GB');
  });
});
