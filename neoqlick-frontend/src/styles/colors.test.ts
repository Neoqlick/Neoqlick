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

/** Colour literals belong to tokens.css. These sit over photos, video and brand bands, or print. */
const LITERAL_ALLOWED = [
  'app/[locale]/videochat/videochat.module.css', // presence dots
  'components/cruising/CruisingMedia.module.css', // scrim over a photo
  'components/neoqlick/neoqlick.module.css', // glass over the night band
  'components/swipe/composer/Composer.module.css', // controls over the camera and the photo
  'components/swipe/ProfileView.module.css', // buttons and badges over a photo
  'components/swipe/Swipe.module.css', // stamps and buttons over a photo
  'components/videochat/GroupCall.module.css', // over video
  'components/videochat/VideochatRoom.module.css', // over video
  'styles/globals.css', // print: always dark on white
];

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
  'components/swipe/FlashViewer.module.css: color: var(--color-ink);', // the Match pill: ink on coral
  // The composer is a night layer over the camera and the photo in both themes, like the viewer.
  'components/swipe/composer/Composer.module.css: background: var(--color-white);',
  'components/swipe/composer/Composer.module.css: color: var(--color-ink);',
  'components/swipe/composer/Composer.module.css: color: var(--color-danger);',
  'components/swipe/composer/Composer.module.css: color: var(--color-brand-dark);',
  'components/swipe/Highlights.module.css: color: var(--color-ink);', // the "In a Highlight" badge: ink on coral
  'components/swipe/ProfileView.module.css: color: var(--color-ink);', // the reveal button, on a white scrim
  'components/swipe/Swipe.module.css: color: var(--color-ink);',
  'components/swipe/Swipe.module.css: color: var(--color-brand);', // stamps on a white scrim
  'components/swipe/Swipe.module.css: color: var(--color-slate);',
];

const SEMANTIC_ONLY = [
  /^(color|border[a-z-]*|outline[a-z-]*):.*var\(--color-(success|danger|warning|info)\)/,
  /^background(-color)?:.*var\(--color-(white|blush|slate|line|line-strong|surface-app)\)/,
  /^color:.*var\(--color-(ink|slate|brand|brand-dark|blush|accent-text)\)/,
  /^(border|outline)[a-z-]*:.*var\(--color-(line|line-strong|slate)\)/,
];

describe('colours in the stylesheets', () => {
  it('use no colour literal outside the files that sit over photos and video', () => {
    const found = FILES.filter((file) => !LITERAL_ALLOWED.includes(file.name)).flatMap((file) =>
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
