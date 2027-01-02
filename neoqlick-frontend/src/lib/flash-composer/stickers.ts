import {
  askingCount,
  clampPlacement,
  isAsking,
  type AskingElement,
  type FlashElement,
  type Placement,
} from './elements';
import { MAX_INTERACTIVE, MAX_MENTIONS, OPTION_MAX, PROMPT_MAX } from './limits';
import { cleanAltText } from './upload';

/** The emoji a slider can carry: eight of the tray's set (the API takes one emoji). */
export const SLIDER_EMOJI = ['😍', '🔥', '😂', '😮', '❤️', '🥺', '😎', '🎉'] as const;

/** The API refuses control characters and the bidirectional overrides: none is ever kept. */
// oxlint-disable-next-line no-control-regex
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;

/** A line of a sticker as it is kept while typing: one line, nothing invisible, at most `max` code points. */
export function cleanStickerText(raw: string, max: number): string {
  return Array.from(raw.replace(INVISIBLE, ' ')).slice(0, max).join('');
}

/** The same line as it is sent: trimmed. */
export const trimmedStickerText = (raw: string, max: number): string =>
  Array.from(cleanStickerText(raw, max).trim()).join('');

/** What is missing from a poll, question or slider, or null when it can be added. */
export type StickerProblem = 'prompt' | 'option1' | 'option2' | 'sameOptions' | 'emoji';

/** The fields of a poll, question or slider while they are being typed. */
export type AskingDraft = {
  kind: AskingElement['kind'];
  prompt: string;
  options: [string, string];
  emoji: string;
};

export const blankDraft = (kind: AskingDraft['kind']): AskingDraft => ({
  kind,
  prompt: '',
  options: ['', ''],
  emoji: SLIDER_EMOJI[0],
});

export const draftOf = (element: AskingElement): AskingDraft => ({
  kind: element.kind,
  prompt: element.prompt,
  options: element.kind === 'poll' ? element.options : ['', ''],
  emoji: element.kind === 'slider' ? element.emoji : SLIDER_EMOJI[0],
});

/** The sticker a draft makes, at a place; the fields are kept as typed and trimmed when sent. */
export function elementOf(id: string, draft: AskingDraft, place: Placement): AskingElement {
  const prompt = trimmedStickerText(draft.prompt, PROMPT_MAX);
  if (draft.kind === 'poll') {
    return {
      ...place,
      id,
      kind: 'poll',
      prompt,
      options: [
        trimmedStickerText(draft.options[0], OPTION_MAX),
        trimmedStickerText(draft.options[1], OPTION_MAX),
      ],
    };
  }
  if (draft.kind === 'slider') return { ...place, id, kind: 'slider', prompt, emoji: draft.emoji };
  return { ...place, id, kind: 'question', prompt };
}

export function draftProblem(draft: AskingDraft): StickerProblem | null {
  const prompt = trimmedStickerText(draft.prompt, PROMPT_MAX);
  if (prompt === '') return 'prompt';
  if (draft.kind === 'poll') {
    const first = trimmedStickerText(draft.options[0], OPTION_MAX);
    const second = trimmedStickerText(draft.options[1], OPTION_MAX);
    if (first === '') return 'option1';
    if (second === '') return 'option2';
    if (first.toLowerCase() === second.toLowerCase()) return 'sameOptions';
  }
  if (draft.kind === 'slider' && !(SLIDER_EMOJI as readonly string[]).includes(draft.emoji)) {
    return 'emoji';
  }
  return null;
}

/**
 * Where the first, second and third mention land: the first under the viewer's notice, the others
 * below the first two asking stickers (which take 38 to 54 % of a 320 px-wide phone's frame), so no
 * mention sits under a poll by default.
 */
const MENTION_Y = [0.25, 0.72, 0.81] as const;

/** Where a new sticker lands, so the ones before it are not hidden. */
export function stickerPlace(
  elements: readonly FlashElement[],
  kind: FlashElement['kind'],
): Pick<Placement, 'x' | 'y'> {
  if (kind === 'mention') {
    const mentions = elements.filter((element) => element.kind === 'mention').length;
    return { x: 0.5, y: MENTION_Y[mentions % MAX_MENTIONS]! };
  }
  return { x: 0.5, y: 0.38 + (askingCount(elements) % MAX_INTERACTIVE) * 0.16 };
}

/** A UUID for a sticker: the API takes only a real one. */
export function newUuid(): string {
  const crypto = globalThis.crypto as Crypto | undefined;
  if (crypto?.randomUUID) return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (crypto?.getRandomValues) crypto.getRandomValues(bytes);
  else for (let at = 0; at < 16; at += 1) bytes[at] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** A username as the API compares it: no leading `@`, lower case. */
export const mentionName = (nickname: string): string =>
  nickname.trim().replace(/^@/, '').toLowerCase();

/** One entry of the `stickers` part, as the API's schema takes it. */
export type StickerPayload = {
  id: string;
  x: number;
  y: number;
  scale: number;
  rotation: number;
} & (
  | { type: 'POLL'; prompt: string; options: [string, string] }
  | { type: 'QUESTION'; prompt: string }
  | { type: 'SLIDER'; prompt: string; emoji: string }
  | { type: 'MENTION'; nickname: string }
);

/** The `stickers` of the Flash, in the order they were added; null when there is none. */
export function buildStickers(elements: readonly FlashElement[]): StickerPayload[] | null {
  const out: StickerPayload[] = [];
  for (const element of elements) {
    if (element.kind === 'text' || element.kind === 'emoji' || element.kind === 'time') continue;
    const at = clampPlacement(element);
    const placed = { id: element.id, x: at.x, y: at.y, scale: at.scale, rotation: at.rotation };
    switch (element.kind) {
      case 'poll':
        out.push({
          ...placed,
          type: 'POLL',
          prompt: trimmedStickerText(element.prompt, PROMPT_MAX),
          options: [
            trimmedStickerText(element.options[0], OPTION_MAX),
            trimmedStickerText(element.options[1], OPTION_MAX),
          ],
        });
        break;
      case 'question':
        out.push({
          ...placed,
          type: 'QUESTION',
          prompt: trimmedStickerText(element.prompt, PROMPT_MAX),
        });
        break;
      case 'slider':
        out.push({
          ...placed,
          type: 'SLIDER',
          prompt: trimmedStickerText(element.prompt, PROMPT_MAX),
          emoji: element.emoji,
        });
        break;
      case 'mention':
        out.push({ ...placed, type: 'MENTION', nickname: mentionName(element.nickname) });
        break;
    }
  }
  return out.length > 0 ? out : null;
}

/** What the alt text is offered from: the text boxes and the prompts, in the order added. Never a mention. */
export function altSources(elements: readonly FlashElement[]): string[] {
  const out: string[] = [];
  for (const element of elements) {
    if (element.kind === 'text') {
      const text = element.text.trim();
      if (text !== '') out.push(text);
    } else if (isAsking(element)) {
      const prompt = trimmedStickerText(element.prompt, PROMPT_MAX);
      if (prompt !== '') out.push(prompt);
    }
  }
  return out;
}

/** The alt text offered from them, cleaned as the field requires and cut at 200. */
export const altFromElements = (elements: readonly FlashElement[]): string =>
  cleanAltText(altSources(elements).join(' '));
