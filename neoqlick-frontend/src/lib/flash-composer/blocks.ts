import {
  colorValue,
  type BakedElement,
  type EmojiElement,
  type PlaceElement,
  type TextAlign,
  type TextElement,
  type TextFont,
  type TimeElement,
  type TimeStyle,
} from './elements';
import { OVERLAY_WIDTH } from './limits';

/**
 * One drawn thing laid out in the overlay's own units: pixels of a frame 1080 wide, at scale 1.
 * The preview (DOM) and the overlay (canvas) both read this, so what the screen shows is what is
 * sent. The element's scale and rotation are applied around its centre afterwards.
 */
export type FontRole = 'display' | 'body' | 'mono';
export type FontSpec = { role: FontRole; weight: number; px: number };

export type Block = {
  font: FontSpec;
  /** The text colour (a hex value). */
  color: string;
  background: { color: string; alpha: number; radius: number } | null;
  align: TextAlign;
  lines: { text: string; width: number }[];
  /** The size of the whole box, padding included. */
  width: number;
  height: number;
  padX: number;
  padY: number;
  lineHeight: number;
  /** Where the baseline sits in a line (px from its top), from the font's own metrics. */
  baseline: number;
};

/** What the layout asks of the browser: the width of a run of text and the font's ascent and descent. */
export type Measurer = {
  width(text: string, font: FontSpec): number;
  vertical(font: FontSpec): { ascent: number; descent: number };
};

/** The longest a line may be before it wraps: 80 % of the frame. */
export const MAX_LINE = OVERLAY_WIDTH * 0.8;
export const TEXT_PX = 64;
export const EMOJI_PX = 128;
export const LINE_HEIGHT = 1.25;
/** A background's alpha for the translucent style: above 128 of 255, so the meter counts it. */
export const TRANSLUCENT_ALPHA = 0.55;
const NIGHT = '#1a1033';
const INK = '#160f2b';
const WHITE = '#ffffff';

const FONTS: Record<TextFont, { role: FontRole; weight: number }> = {
  display600: { role: 'display', weight: 600 },
  display700: { role: 'display', weight: 700 },
  display800: { role: 'display', weight: 800 },
  body: { role: 'body', weight: 500 },
  mono: { role: 'mono', weight: 500 },
};

export const fontOf = (font: TextFont, px = TEXT_PX): FontSpec => ({ ...FONTS[font], px });

/** WCAG relative luminance of a `#rrggbb` colour. */
export function luminance(hex: string): number {
  const channel = (at: number) => {
    const value = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** The shade behind a translucent box: night under a light colour, white under a dark one. */
export const shadeFor = (hex: string): string => (luminance(hex) > 0.35 ? NIGHT : WHITE);

/** Ink on a light colour, white on a dark one: the text of a solid background. */
export const contrastOn = (hex: string): string => (luminance(hex) > 0.4 ? INK : WHITE);

/** Wraps one paragraph greedily on spaces; a word longer than a line is cut between characters. */
export function wrap(
  paragraph: string,
  font: FontSpec,
  max: number,
  measure: Measurer,
): { text: string; width: number }[] {
  const lines: { text: string; width: number }[] = [];
  let current = '';
  const flush = () => {
    lines.push({ text: current, width: measure.width(current, font) });
    current = '';
  };
  for (const word of paragraph.split(' ')) {
    const candidate = current === '' ? word : `${current} ${word}`;
    if (measure.width(candidate, font) <= max) {
      current = candidate;
      continue;
    }
    if (current !== '') flush();
    let rest = word;
    while (measure.width(rest, font) > max && Array.from(rest).length > 1) {
      let cut = '';
      for (const char of Array.from(rest)) {
        if (cut !== '' && measure.width(cut + char, font) > max) break;
        cut += char;
      }
      current = cut;
      flush();
      rest = rest.slice(cut.length);
    }
    current = rest;
  }
  flush();
  return lines;
}

function make(
  lines: { text: string; width: number }[],
  font: FontSpec,
  color: string,
  background: Block['background'],
  align: TextAlign,
  pad: { x: number; y: number },
  measure: Measurer,
): Block {
  const lineHeight = font.px * LINE_HEIGHT;
  const { ascent, descent } = measure.vertical(font);
  const widest = Math.max(0, ...lines.map((line) => line.width));
  return {
    font,
    color,
    background,
    align,
    lines,
    width: widest + pad.x * 2,
    height: lines.length * lineHeight + pad.y * 2,
    padX: pad.x,
    padY: pad.y,
    lineHeight,
    baseline: (lineHeight - (ascent + descent)) / 2 + ascent,
  };
}

function textBlock(element: TextElement, measure: Measurer): Block {
  const font = fontOf(element.font);
  const chosen = colorValue(element.color);
  const paragraphs = element.text.split('\n');
  const lines = paragraphs.flatMap((paragraph) => wrap(paragraph, font, MAX_LINE, measure));
  const boxed = element.background !== 'none';
  const pad = boxed ? { x: font.px * 0.45, y: font.px * 0.25 } : { x: 0, y: 0 };
  const radius = font.px * 0.35;
  if (element.background === 'solid') {
    return make(
      lines,
      font,
      contrastOn(chosen),
      { color: chosen, alpha: 1, radius },
      element.align,
      pad,
      measure,
    );
  }
  if (element.background === 'translucent') {
    // The shade goes the other way from the text, so the text stays readable.
    const shade = shadeFor(chosen);
    return make(
      lines,
      font,
      chosen,
      { color: shade, alpha: TRANSLUCENT_ALPHA, radius },
      element.align,
      pad,
      measure,
    );
  }
  return make(lines, font, chosen, null, element.align, pad, measure);
}

function emojiBlock(element: EmojiElement, measure: Measurer): Block {
  const font: FontSpec = { role: 'body', weight: 400, px: EMOJI_PX };
  const lines = [{ text: element.glyph, width: measure.width(element.glyph, font) }];
  return make(lines, font, WHITE, null, 'center', { x: 0, y: 0 }, measure);
}

const TIME_LOOKS: Record<
  TimeStyle,
  { font: FontSpec; color: string; background: Block['background'] }
> = {
  plain: { font: { role: 'display', weight: 800, px: 72 }, color: WHITE, background: null },
  pill: {
    font: { role: 'display', weight: 700, px: 56 },
    color: INK,
    background: { color: WHITE, alpha: 1, radius: 999 },
  },
  mono: {
    font: { role: 'mono', weight: 500, px: 56 },
    color: WHITE,
    background: { color: NIGHT, alpha: TRANSLUCENT_ALPHA, radius: 20 },
  },
};

function timeBlock(element: TimeElement, measure: Measurer): Block {
  const look = TIME_LOOKS[element.style];
  const lines = [{ text: element.text, width: measure.width(element.text, look.font) }];
  const pad = look.background ? { x: look.font.px * 0.6, y: look.font.px * 0.3 } : { x: 0, y: 0 };
  return make(lines, look.font, look.color, look.background, 'center', pad, measure);
}

/** The Location sticker: the name on a white pill, at the size of the time's pill. */
const PLACE_FONT: FontSpec = { role: 'display', weight: 700, px: 56 };

function placeBlock(element: PlaceElement, measure: Measurer): Block {
  const lines = wrap(element.name, PLACE_FONT, MAX_LINE - PLACE_FONT.px * 1.2, measure);
  const pad = { x: PLACE_FONT.px * 0.6, y: PLACE_FONT.px * 0.3 };
  return make(
    lines,
    PLACE_FONT,
    INK,
    { color: WHITE, alpha: 1, radius: PLACE_FONT.px * 0.8 },
    'center',
    pad,
    measure,
  );
}

/** The layout of any element. */
export function blockOf(element: BakedElement, measure: Measurer): Block {
  if (element.kind === 'text') return textBlock(element, measure);
  if (element.kind === 'emoji') return emojiBlock(element, measure);
  if (element.kind === 'place') return placeBlock(element, measure);
  return timeBlock(element, measure);
}

/** The faces an element draws, with a sample of the text each draws: what must be loaded first. */
export function facesOf(elements: readonly BakedElement[], measure: Measurer): Map<string, string> {
  const faces = new Map<string, string>();
  for (const element of elements) {
    const block = blockOf(element, measure);
    const key = `${block.font.role}:${block.font.weight}`;
    const text = block.lines.map((line) => line.text).join('');
    faces.set(key, (faces.get(key) ?? '') + text);
  }
  return faces;
}
