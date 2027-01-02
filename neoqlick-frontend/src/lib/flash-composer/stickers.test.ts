import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { isAsking, type FlashElement } from './elements';
import { MAX_INTERACTIVE, MAX_MENTIONS, OPTION_MAX, PROMPT_MAX } from './limits';
import {
  altFromElements,
  altSources,
  blankDraft,
  buildStickers,
  cleanStickerText,
  draftProblem,
  elementOf,
  newUuid,
  SLIDER_EMOJI,
  stickerPlace,
  trimmedStickerText,
} from './stickers';
import { textBox } from './test-elements';

/*
 * The API's rules for the `stickers` part (the backend's `swipe-flash-stickers.rules.ts`), written
 * out here so that what the website sends is checked against them in a test. The website itself
 * carries no schema: the server decides, and this copy only catches a change on one side alone.
 */
const INVISIBLE = /[\p{Cc}\u202A-\u202E\u2066-\u2069]/u;
const length = (text: string) => Array.from(text).length;
const text = (max: number) =>
  z
    .string()
    .transform((value) => value.trim())
    .refine((value) => length(value) >= 1 && length(value) <= max && !INVISIBLE.test(value));
const unit = z.number().min(0).max(1);
const position = {
  id: z.uuid(),
  x: unit,
  y: unit,
  scale: z.number().min(0.25).max(4),
  rotation: unit,
};
const emoji = z.string().refine((value) => {
  const parts = [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(value)];
  return parts.length === 1 && /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator})/u.test(value);
});
const api = z.array(
  z.discriminatedUnion('type', [
    z
      .object({
        ...position,
        type: z.literal('POLL'),
        prompt: text(80),
        options: z.tuple([text(24), text(24)]),
      })
      .strict(),
    z.object({ ...position, type: z.literal('QUESTION'), prompt: text(80) }).strict(),
    z.object({ ...position, type: z.literal('SLIDER'), prompt: text(80), emoji }).strict(),
    z.object({ ...position, type: z.literal('MENTION'), nickname: text(40) }).strict(),
  ]),
);

const at = { x: 0.5, y: 0.5, scale: 1, rotation: 0 };
const poll = (id: string, patch: object = {}): FlashElement =>
  ({
    id,
    kind: 'poll',
    prompt: 'Tea or coffee?',
    options: ['Tea', 'Coffee'],
    ...at,
    ...patch,
  }) as FlashElement;
const question = (id: string, prompt = 'Ask me'): FlashElement =>
  ({ id, kind: 'question', prompt, ...at }) as FlashElement;
const slider = (id: string): FlashElement =>
  ({ id, kind: 'slider', prompt: 'How much?', emoji: '🔥', ...at }) as FlashElement;
const mention = (id: string, nickname = 'Ana'): FlashElement =>
  ({ id, kind: 'mention', nickname, ...at }) as FlashElement;

describe('the text of a sticker', () => {
  it('replaces every control character and bidirectional override with a space, as it is typed', () => {
    expect(cleanStickerText('a\tb\nc\u0007d\u202ee\u2067f', 80)).toBe('a b c d e f');
  });

  it('stops at the limit in code points, never in the middle of an emoji', () => {
    expect(Array.from(cleanStickerText('😀'.repeat(100), PROMPT_MAX))).toHaveLength(80);
    expect(trimmedStickerText('   hi   ', 80)).toBe('hi');
  });
});

describe('when a poll, question or slider can be added', () => {
  it('needs a prompt, and for a poll two different options, compared in lower case', () => {
    const draft = { ...blankDraft('poll') };
    expect(draftProblem(draft)).toBe('prompt');
    draft.prompt = 'Q';
    expect(draftProblem(draft)).toBe('option1');
    draft.options = ['Tea', '   '];
    expect(draftProblem(draft)).toBe('option2');
    draft.options = ['Tea', 'tEA '];
    expect(draftProblem(draft)).toBe('sameOptions');
    draft.options = ['Tea', 'Coffee'];
    expect(draftProblem(draft)).toBeNull();
  });

  it('needs one of the eight emoji for a slider', () => {
    expect(SLIDER_EMOJI).toHaveLength(8);
    expect(draftProblem({ ...blankDraft('slider'), prompt: 'Q' })).toBeNull();
    expect(draftProblem({ ...blankDraft('slider'), prompt: 'Q', emoji: 'x' })).toBe('emoji');
  });

  it('keeps the placement when it makes the sticker again', () => {
    const kept = elementOf('id', { ...blankDraft('question'), prompt: ' Hi ' }, { ...at, x: 0.2 });
    expect(kept).toMatchObject({ kind: 'question', prompt: 'Hi', x: 0.2 });
  });
});

describe('where a new one lands', () => {
  it('puts each further interactive sticker 12 % lower, cycling after four, and a mention at 25 %', () => {
    const list = (count: number) => Array.from({ length: count }, (_, n) => question(`q${n}`));
    expect(stickerPlace([], 'poll')).toEqual({ x: 0.5, y: 0.38 });
    expect(stickerPlace(list(1), 'poll').y).toBeCloseTo(0.54);
    expect(stickerPlace(list(3), 'poll').y).toBeCloseTo(0.86);
    expect(stickerPlace(list(4), 'poll').y).toBeCloseTo(0.38);
    expect(stickerPlace([], 'mention')).toEqual({ x: 0.5, y: 0.25 });
    expect(stickerPlace([mention('m1')], 'mention').y).toBeCloseTo(0.72);
    expect(stickerPlace([mention('m1'), mention('m2')], 'mention').y).toBeCloseTo(0.81);
  });
});

describe('the stickers part, against the API’s own rules', () => {
  it('is null when there is no interactive sticker, and leaves the text boxes to the overlay', () => {
    expect(buildStickers([])).toBeNull();
    expect(buildStickers([textBox()])).toBeNull();
  });

  it('is what the API accepts, in the order the stickers were added', () => {
    const made = buildStickers([
      poll(newUuid()),
      mention(newUuid(), 'Ana'),
      question(newUuid()),
      slider(newUuid()),
    ])!;
    expect(made.map((entry) => entry.type)).toEqual(['POLL', 'MENTION', 'QUESTION', 'SLIDER']);
    expect(api.safeParse(made).success).toBe(true);
  });

  it('sends the username in lower case and without the @', () => {
    const [one] = buildStickers([mention(newUuid(), '@Ana_B ')])!;
    expect(one).toMatchObject({ type: 'MENTION', nickname: 'ana_b' });
  });

  it('sends the text trimmed, and a placement inside the API’s ranges whatever the editor held', () => {
    const [one] = buildStickers([
      {
        ...poll(newUuid()),
        prompt: '  Pick  ',
        x: 1.4,
        y: -1,
        scale: 9,
        rotation: 3.25,
      } as FlashElement,
    ])!;
    expect(one).toMatchObject({ prompt: 'Pick', x: 1, y: 0, scale: 4, rotation: 0.25 });
    expect(api.safeParse([one]).success).toBe(true);
  });

  it('stays far under 8 KB and inside every limit with the longest of each', () => {
    const long = (n: number) => '😀'.repeat(n);
    const elements: FlashElement[] = [
      ...Array.from({ length: MAX_INTERACTIVE }, () =>
        poll(newUuid(), {
          prompt: long(PROMPT_MAX),
          options: [long(OPTION_MAX), `${long(OPTION_MAX - 1)}x`],
        }),
      ),
      ...Array.from({ length: MAX_MENTIONS }, (_, n) =>
        mention(newUuid(), `a${n}${'x'.repeat(28)}`),
      ),
    ];
    const made = buildStickers(elements)!;
    expect(made).toHaveLength(MAX_INTERACTIVE + MAX_MENTIONS);
    expect(Buffer.byteLength(JSON.stringify(made), 'utf8')).toBeLessThan(8192);
    expect(api.safeParse(made).success).toBe(true);
  });

  it('makes a real UUID for each sticker, even where the browser has no randomUUID', () => {
    const real = globalThis.crypto.randomUUID;
    Object.defineProperty(globalThis.crypto, 'randomUUID', {
      value: undefined,
      configurable: true,
    });
    try {
      const id = newUuid();
      expect(z.uuid().safeParse(id).success).toBe(true);
      expect(newUuid()).not.toBe(id);
    } finally {
      Object.defineProperty(globalThis.crypto, 'randomUUID', { value: real, configurable: true });
    }
  });

  it('is refused by the API’s rules when the text is not valid: the test really checks something', () => {
    expect(api.safeParse([{ ...buildStickers([poll(newUuid())])![0], prompt: '' }]).success).toBe(
      false,
    );
  });
});

describe('the alt text', () => {
  it('is offered from the text boxes and the prompts in the order added, never a mention or an option', () => {
    const elements = [
      question('q', 'Ask me'),
      textBox({ id: 'T', text: 'Hello' }),
      mention('m', 'secret'),
      poll('p'),
      slider('s'),
    ];
    expect(altSources(elements)).toEqual(['Ask me', 'Hello', 'Tea or coffee?', 'How much?']);
    const alt = altFromElements(elements);
    expect(alt).toBe('Ask me Hello Tea or coffee? How much?');
    expect(alt).not.toContain('secret');
    expect(alt).not.toContain('Coffee');
  });

  it('counts a poll, a question and a slider as asking, and a mention as not', () => {
    expect([poll('a'), question('b'), slider('c'), mention('d')].map(isAsking)).toEqual([
      true,
      true,
      true,
      false,
    ]);
  });
});
