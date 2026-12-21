/**
 * Pure rules of the composer's text fields: the stickers (interactive ones and mentions), the texts
 * that are only checked, and the alt text. Nothing here reads the database; a mention is resolved to
 * a person by the service.
 */
import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { sharesContact } from './swipe-chat-guard.js';

export const STICKERS_INVALID = 'STICKERS_INVALID';
export const MENTION_INVALID = 'MENTION_INVALID';
export const TEXTS_INVALID = 'TEXTS_INVALID';
export const ALT_TEXT_INVALID = 'ALT_TEXT_INVALID';
export const CONTACT_SHARING = 'CONTACT_SHARING';

export const STICKERS_MAX_BYTES = 8192;
export const MAX_INTERACTIVE = 4;
export const MAX_MENTIONS = 3;
export const PROMPT_MAX = 80;
export const OPTION_MAX = 24;
export const TEXTS_MAX = 10;
export const TEXT_MAX = 200;
export const ALT_TEXT_MAX = 200;
export const SCALE_MIN = 0.25;
export const SCALE_MAX = 4;

const bad = (code: string, message: string) => new BadRequestException({ message, code });
export const stickersInvalid = () => bad(STICKERS_INVALID, 'The stickers are not valid');
export const mentionInvalid = () => bad(MENTION_INVALID, 'That person cannot be mentioned');
const contactSharing = () => bad(CONTACT_SHARING, 'A Flash cannot give a way to contact anyone');

/** Control characters and the bidirectional overrides: nothing invisible is ever stored or shown. */
const INVISIBLE = /[\p{Cc}\u202A-\u202E\u2066-\u2069]/u;
const length = (text: string): number => Array.from(text).length;

/** Text as typed: trimmed, 1 to `max` characters, nothing invisible. */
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
  scale: z.number().min(SCALE_MIN).max(SCALE_MAX),
  rotation: unit,
};

/** One grapheme that is an emoji (a sequence or a flag counts as one). */
const EMOJI = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator})/u;
const emoji = z.string().refine((value) => {
  const parts = [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(value)];
  return parts.length === 1 && EMOJI.test(value) && !INVISIBLE.test(value);
});

const poll = z
  .object({
    ...position,
    type: z.literal('POLL'),
    prompt: text(PROMPT_MAX),
    options: z.tuple([text(OPTION_MAX), text(OPTION_MAX)]),
  })
  .strict();
const question = z
  .object({ ...position, type: z.literal('QUESTION'), prompt: text(PROMPT_MAX) })
  .strict();
const slider = z
  .object({ ...position, type: z.literal('SLIDER'), prompt: text(PROMPT_MAX), emoji })
  .strict();
const mention = z.object({ ...position, type: z.literal('MENTION'), nickname: text(40) }).strict();

const clientSticker = z.discriminatedUnion('type', [poll, question, slider, mention]);
export type ClientSticker = z.infer<typeof clientSticker>;
type Interactive = z.infer<typeof poll> | z.infer<typeof question> | z.infer<typeof slider>;

/** A mention as stored: the person's id, never the name. */
const storedMention = z
  .object({ ...position, type: z.literal('MENTION'), userId: z.uuid() })
  .strict();
const storedSticker = z.discriminatedUnion('type', [poll, question, slider, storedMention]);
export type StoredSticker = z.infer<typeof storedSticker>;
export type StoredMention = z.infer<typeof storedMention>;
export type StoredInteractive = Interactive;

export const isMention = (sticker: { type: string }): sticker is StoredMention =>
  sticker.type === 'MENTION';

/** What the strings of a sticker say, for the contact check. */
function textsOf(sticker: ClientSticker): string[] {
  switch (sticker.type) {
    case 'POLL':
      return [sticker.prompt, ...sticker.options];
    case 'QUESTION':
    case 'SLIDER':
      return [sticker.prompt];
    case 'MENTION':
      return [];
  }
}

/**
 * The `stickers` part as the client sent it: null when there is none; otherwise the validated
 * entries (a mention still carries the name it was written with). 400 `STICKERS_INVALID` for a bad
 * shape or limit, 400 `CONTACT_SHARING` for a text that gives a way to contact anyone.
 */
export function parseStickers(value: unknown): ClientSticker[] | null {
  if (value === undefined || value === '') return null;
  if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > STICKERS_MAX_BYTES) {
    throw stickersInvalid();
  }
  let json: unknown;
  try {
    json = JSON.parse(value);
  } catch {
    throw stickersInvalid();
  }
  if (!Array.isArray(json)) throw stickersInvalid();
  if (json.length === 0) return null;
  if (json.length > MAX_INTERACTIVE + MAX_MENTIONS) throw stickersInvalid();
  const parsed = z.array(clientSticker).safeParse(json);
  if (!parsed.success) throw stickersInvalid();
  const entries = parsed.data;
  const mentions = entries.filter((entry) => entry.type === 'MENTION').length;
  if (mentions > MAX_MENTIONS || entries.length - mentions > MAX_INTERACTIVE) {
    throw stickersInvalid();
  }
  if (new Set(entries.map((entry) => entry.id)).size !== entries.length) throw stickersInvalid();
  for (const entry of entries) {
    if (entry.type === 'POLL') {
      const [a, b] = entry.options;
      if (a.toLowerCase() === b.toLowerCase()) throw stickersInvalid();
    }
  }
  if (entries.some((entry) => textsOf(entry).some(sharesContact))) throw contactSharing();
  return entries;
}

/** The stored form of the validated entries, once each mention has been resolved to a person. */
export function toStored(entries: ClientSticker[], people: Map<string, string>): StoredSticker[] {
  return entries.map((entry) => {
    if (entry.type !== 'MENTION') return entry;
    const { nickname, ...rest } = entry;
    const userId = people.get(nickname);
    if (!userId) throw mentionInvalid();
    return { ...rest, userId };
  });
}

/**
 * What a row's `stickers` holds, read again by the same schema: an entry that no longer fits is
 * dropped rather than shown, so a damaged row never breaks a view.
 */
export function readStored(value: unknown): StoredSticker[] {
  if (!Array.isArray(value)) return [];
  const out: StoredSticker[] = [];
  for (const entry of value) {
    const parsed = storedSticker.safeParse(entry);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

/** The sticker texts and positions of a row for a held case: never a mention. */
export function withoutMentions(value: unknown): StoredSticker[] {
  return readStored(value).filter((entry) => entry.type !== 'MENTION');
}

/** What the team reads of a sticker: its texts only. `id` is the list's key, never a position. */
export type AdminSticker =
  | { id: string; type: 'POLL'; prompt: string; options: [string, string] }
  | { id: string; type: 'QUESTION'; prompt: string }
  | { id: string; type: 'SLIDER'; prompt: string; emoji: string }
  | { id: string; type: 'MENTION'; nickname: string | null };

/**
 * The stickers of a row for the moderation panel: the texts, a mention's nickname (`names` maps
 * the person's id; without it, or without a name, null) and never a position, a size, a rotation
 * or an account id. A held case passes no `names` and drops its mentions.
 */
export function adminStickers(value: unknown, names?: Map<string, string | null>): AdminSticker[] {
  return readStored(value).flatMap((entry): AdminSticker[] => {
    switch (entry.type) {
      case 'POLL':
        return [{ id: entry.id, type: 'POLL', prompt: entry.prompt, options: entry.options }];
      case 'QUESTION':
        return [{ id: entry.id, type: 'QUESTION', prompt: entry.prompt }];
      case 'SLIDER':
        return [{ id: entry.id, type: 'SLIDER', prompt: entry.prompt, emoji: entry.emoji }];
      case 'MENTION':
        return names
          ? [{ id: entry.id, type: 'MENTION', nickname: names.get(entry.userId) ?? null }]
          : [];
    }
  });
}

/** The `texts` part: strings that are only checked, never stored. */
export function parseTexts(value: unknown): void {
  if (value === undefined || value === '') return;
  if (typeof value !== 'string') throw bad(TEXTS_INVALID, 'The texts are not valid');
  let json: unknown;
  try {
    json = JSON.parse(value);
  } catch {
    throw bad(TEXTS_INVALID, 'The texts are not valid');
  }
  const parsed = z.array(z.string().refine((item) => length(item) <= TEXT_MAX)).max(TEXTS_MAX);
  const result = parsed.safeParse(json);
  if (!result.success) throw bad(TEXTS_INVALID, 'The texts are not valid');
  if (result.data.some(sharesContact)) throw contactSharing();
}

/** The alt text: null when empty; otherwise trimmed, at most 200 characters, nothing invisible. */
export function parseAltText(value: unknown): string | null {
  if (value === undefined || value === '') return null;
  if (typeof value !== 'string') throw bad(ALT_TEXT_INVALID, 'The description is not valid');
  const clean = value.trim();
  if (clean === '') return null;
  if (length(clean) > ALT_TEXT_MAX || INVISIBLE.test(clean)) {
    throw bad(ALT_TEXT_INVALID, 'The description is not valid');
  }
  if (sharesContact(clean)) throw contactSharing();
  return clean;
}

/** A text that is the answer to a question: 1 to 200 characters, nothing invisible. */
export function cleanAnswer(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.trim();
  if (length(clean) < 1 || length(clean) > TEXT_MAX || INVISIBLE.test(clean)) return null;
  return clean;
}
