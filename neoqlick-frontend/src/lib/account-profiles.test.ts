import { describe, expect, it } from 'vitest';
import { profileCards } from './account-profiles';

const pageUrl = (app: string, locale: string, path = '') =>
  `https://${app}.neoqlick.com/${locale}${path}`;
const originOf = (app: string) => `https://${app}.neoqlick.com`;
const cards = (apps: string[], username: string | null, locale = 'es') =>
  profileCards({
    apps: apps.map((app) => ({ app })) as never,
    username,
    locale,
    pageUrl,
    originOf,
  });

describe('the account’s “Your profiles” cards', () => {
  it('has one card per app entered, in the account’s order, and offers the others apart', () => {
    const { entered, others } = cards(['videochat', 'cruising'], 'ana_88');
    expect(entered.map((card) => card.app)).toEqual(['cruising', 'videochat']);
    expect(others.map((other) => other.app)).toEqual(['swipe']);
    expect(cards([], 'ana_88').entered).toEqual([]);
    expect(cards([], 'ana_88').others.map((other) => other.app)).toEqual([
      'cruising',
      'swipe',
      'videochat',
    ]);
  });

  it('ignores what is not one of the three apps (the admin panel)', () => {
    const { entered, others } = cards(['admin', 'swipe'], 'ana_88');
    expect(entered.map((card) => card.app)).toEqual(['swipe']);
    expect(others).toHaveLength(2);
  });

  it('edits where each app edits today', () => {
    const { entered } = cards(['cruising', 'swipe', 'videochat'], 'ana_88');
    expect(entered.map((card) => card.editHref)).toEqual([
      'https://cruising.neoqlick.com/es/me',
      'https://swipe.neoqlick.com/es/photos',
      'https://videochat.neoqlick.com/es/settings',
    ]);
  });

  it('writes Swipe and Videochat in English or Spanish, and only Cruising in the six languages', () => {
    for (const locale of ['fr', 'de', 'it', 'pt']) {
      const { entered, others } = cards(['cruising', 'swipe', 'videochat'], 'ana_88', locale);
      expect(entered.map((card) => card.editHref)).toEqual([
        `https://cruising.neoqlick.com/${locale}/me`,
        'https://swipe.neoqlick.com/en/photos',
        'https://videochat.neoqlick.com/en/settings',
      ]);
      expect(others).toEqual([]);
    }
    expect(cards([], 'ana_88', 'de').others.map((other) => other.href)).toEqual([
      'https://cruising.neoqlick.com/de',
      'https://swipe.neoqlick.com/en',
      'https://videochat.neoqlick.com/en',
    ]);
  });

  it('shows the short address only where the app has a profile page (never Videochat)', () => {
    const { entered } = cards(['cruising', 'swipe', 'videochat'], 'Ana_88');
    expect(entered.map((card) => card.seeHref)).toEqual([
      'https://cruising.neoqlick.com/ana_88',
      'https://swipe.neoqlick.com/ana_88',
      null,
    ]);
  });

  it('has no address for a username with a dot, a reserved one or none', () => {
    for (const username of ['ana.88', 'map', 'me', 'ab', null]) {
      const { entered } = cards(['cruising', 'swipe'], username);
      expect(entered.map((card) => card.seeHref)).toEqual([null, null]);
    }
  });
});
