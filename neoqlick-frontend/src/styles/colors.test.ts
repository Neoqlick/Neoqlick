import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(import.meta.dirname, '..');

function stylesheets(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return stylesheets(path);
    return entry.name.endsWith('.css') && entry.name !== 'tokens.css' ? [path] : [];
  });
}

const FILES = stylesheets(SRC).map((path) => ({
  name: relative(SRC, path).split(sep).join('/'),
  lines: readFileSync(path, 'utf8').split(/\r?\n/),
}));

/**
 * Brand colours that mean "surface" or "text" must come from the semantic tokens, or the dark
 * theme leaves them behind. These stay: fixed brand uses (a map marker, a coral or night band, a
 * label over a white scrim).
 */
const FIXED_BRAND = [
  'components/cruising/Cruising.module.css: background: var(--color-slate);',
  // The coral publish button carries ink text, and the onDark buttons sit on night surfaces in both themes.
  'components/ui/Button.module.css: color: var(--color-ink);',
  'components/ui/Button.module.css: background: var(--color-white);',
  'components/ui/Button.module.css: background: color-mix(in srgb, var(--color-white) 14%, transparent);',
  'components/layout/AppMenu.module.css: color: var(--color-ink);',
  'components/neoqlick/neoqlick.module.css: color: var(--color-ink);',
  'components/neoqlick/neoqlick.module.css: color: var(--color-blush);',
  'components/swipe/Flash.module.css: color: var(--color-ink);', // the + badge: ink on coral in both themes
  // The full-screen viewer is a night layer over a photo in both themes: white on night, never swapped.
  'components/swipe/FlashViewer.module.css: background: var(--color-white);',
  'components/swipe/FlashViewer.module.css: background: color-mix(in srgb, var(--color-white) 14%, transparent);',
  'components/swipe/FlashViewer.module.css: background: color-mix(in srgb, var(--color-white) 35%, transparent);',
  'components/videochat/VideochatRoom.module.css: color: var(--color-ink);', // the unread count: ink on coral
  'components/swipe/FlashViewer.module.css: color: var(--color-ink);', // the Match pill: ink on coral
  // The composer is a night layer over the camera and the photo in both themes, like the viewer.
  'components/swipe/composer/Composer.module.css: background: var(--color-white);',
  'components/swipe/composer/Composer.module.css: color: var(--color-ink);',
  'components/swipe/composer/Composer.module.css: color: var(--color-danger);',
  'components/swipe/composer/Composer.module.css: color: var(--color-brand-dark);',
  // White and night mixes on the night composer: the meter's track, the emoji hover, the mono time on night.
  'components/swipe/composer/Composer.module.css: background: color-mix(in srgb, var(--color-white) 28%, transparent);',
  'components/swipe/composer/Composer.module.css: background: color-mix(in srgb, var(--color-white) 14%, transparent);',
  'components/swipe/composer/Composer.module.css: background: var(--color-night);',
  'components/swipe/Highlights.module.css: color: var(--color-ink);', // the "In a Highlight" badge: ink on coral
  'components/swipe/ProfileView.module.css: color: var(--color-ink);', // the reveal button, on a white scrim
  'components/swipe/Swipe.module.css: color: var(--color-ink);',
  'components/swipe/Swipe.module.css: color: var(--color-brand);', // stamps on a white scrim
  'components/swipe/Swipe.module.css: color: var(--color-slate);',
  // A white scrim over a photo, in both themes.
  'components/swipe/ProfileView.module.css: background: color-mix(in srgb, var(--color-white) 92%, transparent);',
  'components/swipe/Swipe.module.css: background: color-mix(in srgb, var(--color-white) 85%, transparent);',
  'components/swipe/Swipe.module.css: background: color-mix(in srgb, var(--color-white) 92%, transparent);',
  // A sticker is a light card over a photo in both themes: ink on lilac, white on violet, whatever the theme.
  'components/swipe/stickers/Sticker.module.css: background: var(--color-blush);',
  'components/swipe/stickers/Sticker.module.css: color: var(--color-ink);',
  'components/swipe/stickers/Sticker.module.css: background: var(--color-white);',
  'components/swipe/stickers/Sticker.module.css: background: color-mix(in srgb, var(--color-white) 24%, transparent);',
  'components/swipe/stickers/Sticker.module.css: background: color-mix(in srgb, var(--color-brand) 30%, var(--color-white));',
  'components/swipe/stickers/Sticker.module.css: color: var(--color-danger);',
  'components/swipe/stickers/Sticker.module.css: color: var(--color-slate);',
  'components/swipe/stickers/Sticker.module.css: background: color-mix(in srgb, var(--color-white) 18%, transparent);',
  'components/swipe/stickers/Sticker.module.css: background: color-mix(in srgb, var(--color-white) 14%, transparent);',
  // The place picker's hover, on the composer's dark tray like the sticker panels'.
  'components/swipe/composer/PlacePicker.module.css: background: color-mix(in srgb, var(--color-white) 14%, transparent);',
  // Print: always dark on white.
  'styles/globals.css: background: var(--color-white);',
  'styles/globals.css: color: var(--color-ink);',
];

const SEMANTIC_ONLY = [
  /^(color|border[a-z-]*|outline[a-z-]*):.*var\(--color-(success|danger|warning|info)\)/,
  /^background(-color)?:.*var\(--color-(white|blush|slate|line|line-strong|surface-app)\)/,
  /^color:.*var\(--color-(ink|slate|brand|brand-dark|blush|accent-text)\)/,
  /^(border|outline)[a-z-]*:.*var\(--color-(line|line-strong|slate)\)/,
];

describe('colours in the stylesheets', () => {
  it('use no colour literal (tokens.css has them all)', () => {
    const found = FILES.flatMap((file) =>
      file.lines
        .map((line, index) => ({ line: line.trim(), at: `${file.name}:${index + 1}` }))
        .filter(({ line }) => /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i.test(line))
        .map(({ at, line }) => `${at} ${line}`),
    );
    expect(found).toEqual([]);
  });

  it('use semantic tokens for surfaces, text and lines', () => {
    const found = FILES.flatMap((file) =>
      file.lines
        .map((line) => line.trim())
        .filter((line) => SEMANTIC_ONLY.some((rule) => rule.test(line)))
        .map((line) => `${file.name}: ${line}`),
    ).filter((entry) => !FIXED_BRAND.includes(entry));
    expect(found).toEqual([]);
  });
});
