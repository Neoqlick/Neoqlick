/**
 * The emoji of the tray: a fixed set from Unicode in four categories, each a single code point
 * (with at most a variation selector), so every device draws it as one picture. The device's own
 * emoji font draws it, and it is baked into the overlay, so every viewer sees the same.
 */
export const EMOJI_CATEGORIES = ['faces', 'hearts', 'party', 'nature'] as const;
export type EmojiCategory = (typeof EMOJI_CATEGORIES)[number];

export const EMOJI: Record<EmojiCategory, readonly string[]> = {
  faces: ['😀', '😂', '🤣', '😊', '😍', '😘', '😎', '🥳', '😉', '🤔', '😮', '😢', '😭', '🥺', '🙈'],
  hearts: [
    '❤️',
    '🧡',
    '💛',
    '💚',
    '💙',
    '💜',
    '🖤',
    '💕',
    '🔥',
    '✨',
    '👍',
    '👏',
    '🙌',
    '🙏',
    '💪',
  ],
  party: ['🎉', '🎈', '🎁', '🎶', '🎤', '📸', '🎬', '🍾', '🥂', '🍻', '🎂', '🏆', '💯', '⭐', '⚡'],
  nature: [
    '☀️',
    '🌙',
    '🌈',
    '🌸',
    '🌹',
    '🌴',
    '🌊',
    '🐶',
    '🐱',
    '🦋',
    '🍕',
    '🍔',
    '🍓',
    '☕',
    '✈️',
  ],
};

/** A code point that no font has: how wide the device draws a glyph it cannot draw. */
export const MISSING_GLYPH = '\u{10FFFE}';

/**
 * Keeps the emoji the device can draw. `width` is how wide the device draws a string; a glyph that
 * is as wide as the missing-glyph box (and the box itself is not zero wide) is a missing one.
 * Without a way to measure, every emoji is kept, and so when more than half of them measure as
 * missing: that is a measurement that cannot be trusted (a font not loaded yet), not a device that
 * lacks most of the emoji.
 */
export function drawable(
  glyphs: readonly string[],
  width: ((text: string) => number) | null,
): string[] {
  if (!width) return [...glyphs];
  const missing = width(MISSING_GLYPH);
  if (!(missing > 0)) return [...glyphs];
  const kept = glyphs.filter((glyph) => Math.abs(width(glyph) - missing) > 0.5);
  return kept.length * 2 < glyphs.length ? [...glyphs] : kept;
}
