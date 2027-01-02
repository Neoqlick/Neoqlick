import type { PlaceChoice } from '../swipe-places';
import {
  MAX_ELEMENTS,
  MAX_INTERACTIVE,
  MAX_MENTIONS,
  MAX_TEXT_BOXES,
  SCALE_MAX,
  SCALE_MIN,
} from './limits';

/** Where an element is in the 9:16 frame: its centre as fractions, a scale and a fraction of a turn. */
export type Placement = { x: number; y: number; scale: number; rotation: number };

/** The five text styles: the brand fonts the site already hosts, by weight. */
export const TEXT_FONTS = ['display600', 'display700', 'display800', 'body', 'mono'] as const;
export type TextFont = (typeof TEXT_FONTS)[number];
export const TEXT_BACKGROUNDS = ['none', 'solid', 'translucent'] as const;
export type TextBackground = (typeof TEXT_BACKGROUNDS)[number];
export const TEXT_ALIGNS = ['left', 'center', 'right'] as const;
export type TextAlign = (typeof TEXT_ALIGNS)[number];
export const TIME_STYLES = ['plain', 'pill', 'mono'] as const;
export type TimeStyle = (typeof TIME_STYLES)[number];

/**
 * The twelve colours of a text: every one is a brand token of `tokens.css` (a test reads the
 * file), and `key` names it in `FlashComposer.colors`.
 */
export const PALETTE = [
  { key: 'white', value: '#ffffff' },
  { key: 'lilac', value: '#f1ecfd' },
  { key: 'pink', value: '#ffd1db' },
  { key: 'coral', value: '#ff5a7a' },
  { key: 'lavender', value: '#a78bfa' },
  { key: 'violet', value: '#7c3aed' },
  { key: 'deepViolet', value: '#5b21b6' },
  { key: 'grape', value: '#2b0f4d' },
  { key: 'ink', value: '#160f2b' },
  { key: 'green', value: '#1f9d55' },
  { key: 'amber', value: '#f5a524' },
  { key: 'blue', value: '#2f5fb4' },
] as const;
export type ColorKey = (typeof PALETTE)[number]['key'];

export type TextElement = Placement & {
  id: string;
  kind: 'text';
  text: string;
  font: TextFont;
  color: ColorKey;
  background: TextBackground;
  align: TextAlign;
};
export type EmojiElement = Placement & { id: string; kind: 'emoji'; glyph: string };
export type TimeElement = Placement & { id: string; kind: 'time'; text: string; style: TimeStyle };
/**
 * The Location sticker: a pill with the place's name, drawn into the overlay like a text. It also
 * carries what the publish sends (the picked result's token or the plain label), so it is data and
 * pixels both; its box on the frame is the box of the pill as drawn.
 */
export type PlaceElement = Placement & {
  id: string;
  kind: 'place';
  /** What is sent with the Flash: a result's token (with when it was issued) or a plain label. */
  choice: PlaceChoice;
  /** What the pill says: the result's name, or the label. */
  name: string;
};
/** What the overlay PNG draws: pixels. */
export type BakedElement = TextElement | EmojiElement | TimeElement | PlaceElement;

/**
 * The interactive stickers: data, not pixels. The editor shows them as DOM, the overlay never draws
 * them and the viewer renders them live from what the API sends.
 */
export type PollElement = Placement & {
  id: string;
  kind: 'poll';
  prompt: string;
  options: [string, string];
};
export type QuestionElement = Placement & { id: string; kind: 'question'; prompt: string };
export type SliderElement = Placement & {
  id: string;
  kind: 'slider';
  prompt: string;
  emoji: string;
};
export type MentionElement = Placement & { id: string; kind: 'mention'; nickname: string };
export type AskingElement = PollElement | QuestionElement | SliderElement;
export type StickerElement = AskingElement | MentionElement;
export type FlashElement = BakedElement | StickerElement;

export const isBaked = (element: FlashElement): element is BakedElement =>
  element.kind === 'text' ||
  element.kind === 'emoji' ||
  element.kind === 'time' ||
  element.kind === 'place';
export const placeOf = (elements: readonly FlashElement[]): PlaceElement | undefined =>
  elements.find((element): element is PlaceElement => element.kind === 'place');
export const isSticker = (element: FlashElement): element is StickerElement => !isBaked(element);
export const isAsking = (element: FlashElement): element is AskingElement =>
  element.kind === 'poll' || element.kind === 'question' || element.kind === 'slider';
/** The elements the overlay draws. */
export const bakedOf = (elements: readonly FlashElement[]): BakedElement[] =>
  elements.filter(isBaked);

/** What the next text box starts with: the style last used. */
export type TextStyle = Pick<TextElement, 'font' | 'color' | 'background' | 'align'>;
export const DEFAULT_TEXT_STYLE: TextStyle = {
  font: 'display700',
  color: 'white',
  background: 'none',
  align: 'center',
};

/** Where a new place sticker lands: low in the frame, where a location sits in a story. */
export const NEW_PLACE_PLACE = { x: 0.5, y: 0.78 } as const;

/** Where a new text box lands (the centre, a little above the middle), and the step of each emoji. */
export const NEW_TEXT_PLACE = { x: 0.5, y: 0.42 } as const;
export const EMOJI_STEP = 0.04;
export const EMOJI_STEPS = 5;

export const colorValue = (key: ColorKey): string =>
  PALETTE.find((color) => color.key === key)?.value ?? PALETTE[0].value;

export const textBoxCount = (elements: readonly FlashElement[]): number =>
  elements.filter((element) => element.kind === 'text').length;

export const askingCount = (elements: readonly FlashElement[]): number =>
  elements.filter(isAsking).length;
export const mentionCount = (elements: readonly FlashElement[]): number =>
  elements.filter((element) => element.kind === 'mention').length;

/** Why one more element of a kind cannot be added right now, or null when it can. */
export function addBlock(
  elements: readonly FlashElement[],
  kind: FlashElement['kind'],
): 'textBoxes' | 'elements' | 'asking' | 'mentions' | null {
  if (elements.length >= MAX_ELEMENTS) return 'elements';
  if (kind === 'text' && textBoxCount(elements) >= MAX_TEXT_BOXES) return 'textBoxes';
  if (
    (kind === 'poll' || kind === 'question' || kind === 'slider') &&
    askingCount(elements) >= MAX_INTERACTIVE
  )
    return 'asking';
  if (kind === 'mention' && mentionCount(elements) >= MAX_MENTIONS) return 'mentions';
  return null;
}

export const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

/** A placement the editor can show: the centre inside the frame, the scale in range, a turn in [0, 1). */
export function clampPlacement(place: Placement): Placement {
  const turn = place.rotation - Math.floor(place.rotation);
  return {
    x: clamp(place.x, 0, 1),
    y: clamp(place.y, 0, 1),
    scale: clamp(place.scale, SCALE_MIN, SCALE_MAX),
    rotation: Number.isFinite(turn) ? turn : 0,
  };
}

/** Each new emoji sits a little lower and to the right of the one before, so equal ones do not hide. */
export function emojiPlace(elements: readonly FlashElement[]): Pick<Placement, 'x' | 'y'> {
  const emoji = elements.filter((element) => element.kind === 'emoji').length;
  const shift = (emoji % EMOJI_STEPS) * EMOJI_STEP;
  return { x: 0.5 + shift, y: 0.5 + shift };
}

/** A fresh id for an element: a UUID where the browser has one. */
export function newId(): string {
  const crypto = globalThis.crypto as Crypto | undefined;
  if (crypto?.randomUUID) return crypto.randomUUID();
  return `e${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}
