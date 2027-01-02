import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import { joinedSentence } from '@/lib/live-room';
import de from './de.json';
import en from './en.json';
import es from './es.json';
import fr from './fr.json';
import it_ from './it.json';
import pt from './pt.json';
import ptBr from './pt-br.json';

/*
 * The words of the Live room: one heart in the place of five reactions, the "joined" line, the pin,
 * comments off and the optional title, in every language of the site.
 */
const CATALOGUES = { en, es, fr, de, it: it_, pt, 'pt-br': ptBr } as const;
type Locale = keyof typeof CATALOGUES;

const live = (locale: Locale) =>
  createTranslator({
    locale,
    messages: CATALOGUES[locale] as never,
    namespace: 'Swipe.live' as never,
  }) as unknown as (key: string, values?: Record<string, string | number>) => string;

const say = (locale: Locale, joined: { names: string[]; others: number }) => {
  const { key, values } = joinedSentence(joined);
  return live(locale)(key, values);
};

describe.each(Object.keys(CATALOGUES) as Locale[])('%s', (locale) => {
  const messages = CATALOGUES[locale].Swipe.live as Record<string, unknown> & {
    studio: Record<string, string>;
    viewer: Record<string, string>;
    errors: Record<string, string>;
  };

  it('has the new words, each a sentence of its own', () => {
    for (const key of ['joined', 'joinedMore', 'pin', 'unpin', 'commentsOff']) {
      expect(messages[key], key).toBeTypeOf('string');
    }
    for (const key of ['titleOptional', 'commentsOff', 'commentsOn', 'startHint']) {
      expect(messages.studio[key], `studio.${key}`).toBeTypeOf('string');
    }
    expect(messages.viewer.heart).toBeTypeOf('string');
    expect(messages.errors.titleTooLong).toContain('{max}');
    expect(new Set([messages.pin, messages.unpin]).size).toBe(2);
    expect(messages.studio.commentsOff).not.toBe(messages.studio.commentsOn);
  });

  it('keeps nothing of the five reactions or of the title that was required', () => {
    expect(messages).not.toHaveProperty('reactions');
    expect(messages.viewer).not.toHaveProperty('reactionsLabel');
    expect(messages.studio).not.toHaveProperty('titleLabel');
    expect(messages.studio).not.toHaveProperty('titlePlaceholder');
    expect(messages.studio).not.toHaveProperty('titleHint');
    expect(messages.errors).not.toHaveProperty('titleRequired');
    // The start hint no longer asks for a title.
    expect(messages.studio.startHint.toLowerCase()).not.toMatch(/titl|titre|titel|titolo|título/);
  });

  it('puts "joined" together for one, two, three and many, with no braces left over', () => {
    const lines = [
      say(locale, { names: ['Ana'], others: 0 }),
      say(locale, { names: ['Ana', 'Luis'], others: 0 }),
      say(locale, { names: ['Ana', 'Luis', 'Sam'], others: 0 }),
      say(locale, { names: ['Ana'], others: 1 }),
      say(locale, { names: ['Ana', 'Luis', 'Sam'], others: 12 }),
    ];
    for (const line of lines) expect(line, line).not.toMatch(/[{}]/);
    expect(new Set(lines).size).toBe(5);
    expect(lines[0]).toContain('Ana');
    expect(lines[1]).toMatch(/Ana.*Luis/);
    expect(lines[2]).toMatch(/Ana.*Luis.*Sam/);
    expect(lines[2]).not.toContain('Sam,');
    expect(lines[4]).toMatch(/Ana.*Luis.*Sam.*12/);
    expect(lines[3]).toContain('Ana');
    // Names that are not the first ones are not in a line that does not name them.
    expect(lines[0]).not.toContain('Luis');
  });
});

describe('the English and Spanish sentences, word for word', () => {
  it.each([
    [{ names: ['Ana'], others: 0 }, 'Ana joined', 'Ana se ha unido'],
    [{ names: ['Ana', 'Luis'], others: 0 }, 'Ana and Luis joined', 'Ana y Luis se han unido'],
    [
      { names: ['Ana', 'Luis', 'Sam'], others: 0 },
      'Ana, Luis and Sam joined',
      'Ana, Luis y Sam se han unido',
    ],
    [
      { names: ['Ana', 'Luis', 'Sam'], others: 12 },
      'Ana, Luis, Sam and 12 others joined',
      'Ana, Luis, Sam y 12 más se han unido',
    ],
    [{ names: ['Ana'], others: 1 }, 'Ana and 1 other joined', 'Ana y 1 más se han unido'],
  ])('%j', (joined, english, spanish) => {
    expect(say('en', joined)).toBe(english);
    expect(say('es', joined)).toBe(spanish);
  });

  it('is the spec words and no more: Pin, Unpin, Comments are off, Title (optional)', () => {
    expect(en.Swipe.live.pin).toBe('Pin');
    expect(en.Swipe.live.unpin).toBe('Unpin');
    expect(en.Swipe.live.commentsOff).toBe('Comments are off');
    expect(en.Swipe.live.studio.titleOptional).toBe('Title (optional)');
    expect(es.Swipe.live.pin).toBe('Fijar');
    expect(es.Swipe.live.commentsOff).toBe('Los comentarios están desactivados');
    expect(es.Swipe.live.studio.titleOptional).toBe('Título (opcional)');
  });
});

describe('the panel says it when a Live has no title', () => {
  it('in English and Spanish, the languages of the admin host', () => {
    expect(en.AdminSwipe.noTitle).toBe('No title');
    expect(es.AdminSwipe.noTitle).toBe('Sin título');
  });
});

const GUEST_WORDS = [
  'ask',
  'asked',
  'invite',
  'accept',
  'decline',
  'join',
  'notNow',
  'goLive',
  'cancel',
  'off',
  'back',
  'wants',
  'invitedYou',
  'notice',
  'full',
  'refused',
  'recordedNote',
] as const;

describe.each(Object.keys(CATALOGUES) as Locale[])('the guests of a Live in %s', (locale) => {
  const messages = CATALOGUES[locale].Swipe.live as Record<string, unknown> & {
    guest: Record<string, string>;
  };
  const t = live(locale);

  it('has every word of the stage, and nothing more', () => {
    expect(Object.keys(messages.guest).sort()).toEqual([...GUEST_WORDS].sort());
    for (const word of GUEST_WORDS) expect(messages.guest[word], word).toBeTruthy();
  });

  it('says each button with a word of its own, so that two choices are never one', () => {
    const buttons = ['accept', 'decline', 'join', 'notNow', 'cancel', 'goLive', 'invite', 'ask'];
    expect(new Set(buttons.map((word) => messages.guest[word])).size).toBe(buttons.length);
    expect(messages.guest.ask).not.toBe(messages.guest.asked);
  });

  it('uses the word the Live already uses for going live', () => {
    expect(messages.guest.goLive).toBe(messages.goLive);
  });

  it('puts the name in the lines of the stage, with no braces left over', () => {
    for (const line of [
      t('guest.wants', { name: 'Ana' }),
      t('guest.invitedYou', { name: 'Ana' }),
      t('stageOn', { name: 'Ana' }),
      t('stageOff', { name: 'Ana' }),
    ]) {
      expect(line, line).toContain('Ana');
      expect(line, line).not.toMatch(/[{}]/);
    }
    expect(t('stageOn', { name: 'Ana' })).not.toBe(t('stageOff', { name: 'Ana' }));
  });

  it('tells the guest, in one sentence, that those watching see and hear them and may capture their screen', () => {
    const notice = messages.guest.notice!;
    expect(notice.length).toBeLessThan(120);
    // No recording is promised or implied: there is none.
    expect(notice.toLowerCase()).not.toMatch(
      /record|grab|enregistr|aufzeichn|registr|gravad|grava|graba/,
    );
  });

  it('is short: no label of a button is a sentence', () => {
    for (const word of [
      'ask',
      'asked',
      'invite',
      'accept',
      'decline',
      'join',
      'notNow',
      'off',
      'back',
    ]) {
      expect(messages.guest[word]!.length, word).toBeLessThanOrEqual(26);
    }
  });
});

it('says the English words of the contract word for word', () => {
  const guest = en.Swipe.live.guest;
  expect(guest).toMatchObject({
    ask: 'Ask to join',
    asked: 'Request sent',
    invite: 'Invite',
    accept: 'Accept',
    decline: 'Decline',
    join: 'Join',
    notNow: 'Not now',
    goLive: 'Go live',
    cancel: 'Cancel',
    off: 'Off camera',
    back: 'Back to watching',
    wants: '{name} wants to join',
    invitedYou: '{name} invited you',
    notice: 'Everyone watching sees and hears you, and could capture their screen.',
  });
  expect(en.Swipe.live.stageOn).toBe('{name} is on camera');
  expect(en.Swipe.live.stageOff).toBe('{name} is off camera');
});
