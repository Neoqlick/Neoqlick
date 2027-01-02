import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { routing } from '@/i18n/routing';

/**
 * Cruising puts no cap on how much a person uses it: no conversations, proposals, reviews,
 * check-ins, winks, uploads, room messages, photos, videos, favourites, trips, meetups or places
 * in a meetup, in any of its languages. What stays is said as what it is (a report's daily count,
 * a file's size, a text's length, how long a trip lasts, a wait of a minute).
 */
type Tree = { [key: string]: string | Tree | Tree[] | string[] };

const LANGUAGES = ['en', 'es', 'fr', 'de', 'it', 'pt', 'pt-br'] as const;

function load(locale: string): Tree {
  return JSON.parse(readFileSync(join(import.meta.dirname, `${locale}.json`), 'utf8')) as Tree;
}

function leaves(node: unknown, prefix = ''): [string, string][] {
  if (typeof node === 'string') return [[prefix, node]];
  if (Array.isArray(node)) return node.flatMap((item, i) => leaves(item, `${prefix}[${i}]`));
  if (node && typeof node === 'object') {
    return Object.entries(node).flatMap(([key, value]) =>
      leaves(value, prefix ? `${prefix}.${key}` : key),
    );
  }
  return [];
}

/** What a removed cap once had a text for: none of these keys may come back, in any language. */
const REMOVED_KEYS = [
  'Cruising.reviews.tooManyToday',
  'Cruising.spotForm.tooManyToday',
  'Cruising.presence.tooManyToday',
  'Cruising.members.tooManyConversations',
  'Cruising.media.perDay',
  'Cruising.media.perAlbum',
  'Cruising.media.errors.limit',
  'Cruising.media.errors.tooManyToday',
  'Cruising.media.errors.albumFull',
  'Cruising.favorites.full',
  'Cruising.meetups.tooManyThisWeek',
  'Cruising.trips.tooMany',
  'Cruising.winks.tooMany',
];

/** A number (or its word) next to what a person makes or uses, in the seven languages. */
const NUMBER =
  '(?<![\\p{L}\\d])(?:3|5|10|12|20|30|50|100|200|three|five|ten|twelve|twenty|thirty|tres|cinco|diez|doce|veinte|treinta|cien|trois|cinq|dix|douze|vingt|trente|drei|fünf|zehn|zwölf|zwanzig|dreißig|tre|cinque|dieci|dodici|venti|trenta|três|dez|doze|vinte|trinta)(?![\\p{L}\\d])';
const THING =
  '(?:spots?|places?|lugares?|lieux?|orte?|luoghi|luogo|locais|local|lugar|proposals?|propuestas?|propositions?|vorschl\\p{L}+|propost\\p{L}+|sugest\\p{L}+|reviews?|opiniones|avis|bewertungen|recensioni|avalia\\p{L}+|check-?ins?|winks?|gui\\p{L}+|clins|zwinker\\p{L}*|occhiolini|piscad\\p{L}+|uploads?|subidas|envois|carregamentos|caricamenti|envios|photos?|fotos?|videos?|vídeos?|vidéos?|favou?rites?|favoritos?|favoris|lieblings\\p{L}+|preferiti|trips?|viajes?|voyages?|reisen|viaggi|viagens|meetups?|quedadas|rencontres|treffen|incontri|encontros|conversations?|conversaciones|unterhaltungen|conversazioni|conversas|messages?|mensajes|nachrichten|messaggi|mensagens)';
const CAP_AMOUNT = new RegExp(`${NUMBER}\\W+(?:\\p{L}+\\W+){0,2}${THING}`, 'iu');
const CAP_OF = new RegExp(`\\b(?:of|de|sur|von|di|su)\\s+\\{max\\}`, 'iu');
/** "From 2 to 50": a highest number of places. */
const RANGE_TO = /(?:\b2\b\W+(?:to|a|à|bis|fino a|até)\W+50\b)/iu;
const ALLOWANCE =
  /(?:left|remaining|restante?s?|restant[es]?|übrig|rimast[oi]|resta|restam|quedan?)\W+(?:\p{L}+\W+){0,2}(?:today|hoy|aujourd|heute|oggi|hoje)/iu;
const COMES_BACK = /(?:tomorrow|mañana|demain|morgen|domani|amanhã|in a few days|unos días)/iu;

/**
 * What stays, each said as what it is: the daily count of reports and of safety alerts, a
 * person's own settings for how often we notify them, a badge's thresholds, a trip's and a
 * meetup's length and reach, and the other apps' and the team's own texts.
 */
const STAYS = [
  'Cruising.report.',
  'Cruising.safety.',
  'Cruising.badges.',
  'Cruising.meFavorites.',
  'Cruising.me.lookingForCount',
  'Cruising.rooms.rules',
  'Cruising.rooms.count24h',
  'Cruising.winks.lead',
  'Cruising.visits.',
  'Cruising.trips.announceLead',
  'Cruising.trips.visitingLead',
  'Cruising.trips.errors.',
  'Cruising.meetups.errors.',
  'Cruising.meetups.planLead',
];
const counted = (key: string) =>
  key.startsWith('Cruising.') && !STAYS.some((prefix) => key.startsWith(prefix));

describe.each(LANGUAGES)('Cruising speaks of no cap on use, in %s', (locale) => {
  const messages = load(locale);
  const texts = leaves(messages);
  const cruising = texts.filter(([key]) => counted(key));
  const text = (key: string) => texts.find(([k]) => k === key)?.[1];

  it('has none of the texts of the removed caps', () => {
    const keys = new Set(texts.map(([key]) => key));
    for (const removed of REMOVED_KEYS) expect(keys.has(removed), removed).toBe(false);
  });

  it('says no number of things a person may have or do', () => {
    for (const [key, value] of cruising) {
      if (/^Cruising\.(places|tour|health|osm|guides|landing\.faq)/.test(key)) continue;
      // A file's size is a shape of a thing, not a cap.
      const withoutSizes = value.replace(/\d+\s?MB/g, '');
      expect(CAP_AMOUNT.test(withoutSizes), `${key}: ${value}`).toBe(false);
      expect(CAP_OF.test(value), `${key}: ${value}`).toBe(false);
    }
  });

  it('never says what is left of a day, or that it comes back tomorrow', () => {
    for (const [key, value] of cruising) {
      expect(ALLOWANCE.test(value), `${key}: ${value}`).toBe(false);
      // The safety alerts' and reports' daily counts stay; a trip is removed the day after it ends.
      if (/^Cruising\.(safety|report|trips\.pageLead)/.test(key)) continue;
      expect(COMES_BACK.test(value), `${key}: ${value}`).toBe(false);
    }
  });

  it('counts photos and videos alone, with no "of {max}"', () => {
    for (const key of ['Cruising.media.photosCount', 'Cruising.media.videosCount']) {
      expect(text(key), key).toContain('{count}');
      expect(text(key), key).not.toContain('{max}');
    }
  });

  it('puts no highest number on the places of a meetup', () => {
    for (const key of ['Cruising.meetups.capacityHint', 'Cruising.meetups.errors.capacity']) {
      expect(RANGE_TO.test(text(key)!), key).toBe(false);
      expect(text(key), key).not.toMatch(/\b50\b/);
    }
  });

  it('keeps the trip lead to how far ahead and how long, with no count of trips', () => {
    expect(text('Cruising.trips.announceLead')).not.toMatch(/\b3\b|\btr[eê]s\b|\bdrei\b|\btres\b/i);
  });

  it('tells a wait of a minute where a plain 429 can come back', () => {
    for (const key of [
      'Cruising.reviews.waitAMinute',
      'Cruising.spotForm.waitAMinute',
      'Cruising.presence.waitAMinute',
      'Cruising.members.waitAMinute',
      'Cruising.media.errors.waitAMinute',
      'Cruising.meetups.waitAMinute',
      'Cruising.winks.waitAMinute',
    ]) {
      expect(text(key), key).toBe(text('Swipe.flash.errors.slowDown'));
    }
  });

  it('keeps the daily count of reports and of safety alerts, which stay', () => {
    expect(text('Cruising.report.tooManyToday')).toBeTruthy();
    expect(text('Cruising.safety.tooManyToday')).toBeTruthy();
  });

  it('has the paging of the lists, the way to everyone going and the busy video queue', () => {
    for (const key of [
      'Cruising.paging.more',
      'Cruising.paging.first',
      'Cruising.meetups.seeAll',
      'Cruising.meetups.allGoingTitle',
      'Cruising.media.errors.videoQueueBusy',
    ]) {
      expect(text(key), key).toBeTruthy();
    }
    // The queue is busy for a few minutes: no allowance, no "today".
    expect(text('Cruising.media.errors.videoQueueBusy')).not.toMatch(COMES_BACK);
  });
});

describe('the languages of Cruising', () => {
  it('are the seven of the portal: none is left out of this check', () => {
    expect([...LANGUAGES].toSorted()).toEqual([...routing.locales].toSorted());
  });
});
