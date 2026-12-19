import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * A page's width belongs to `Page` ("Page layout" in "Brand and tokens" of the architecture). Two
 * checks read the stylesheets: no one but `Page.module.css` reads a `--page-*` token, and every
 * `max-width` with a literal number (`40rem`, `min(26rem, 90%)`) is on the allow-list below, which
 * holds only blocks inside a page: a card, a paragraph, a popover, a field. A page that needs a
 * width takes one of the four from `Page`; adding to the list is a decision, with its reason.
 */

const SRC = join(import.meta.dirname, '..', '..');

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? files(path) : [path];
  });
}

const rel = (path: string) => relative(SRC, path).split(sep).join('/');

type Declaration = { selector: string; property: string; value: string };

/** Every declaration of a stylesheet with the selector that holds it (at-rules left out). */
export function declarations(css: string): Declaration[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const found: Declaration[] = [];
  const stack: string[] = [];
  let buffer = '';
  for (const char of source) {
    if (char === '{') {
      stack.push(buffer.trim().replace(/\s+/g, ' '));
      buffer = '';
    } else if (char === '}') {
      const selector = stack.pop() ?? '';
      if (!selector.startsWith('@')) {
        for (const declaration of buffer.split(';')) {
          const colon = declaration.indexOf(':');
          if (colon < 0) continue;
          found.push({
            selector,
            property: declaration.slice(0, colon).trim().toLowerCase(),
            value: declaration
              .slice(colon + 1)
              .trim()
              .replace(/\s+/g, ' '),
          });
        }
      }
      buffer = '';
    } else {
      buffer += char;
    }
  }
  return found;
}

/** A `max-width` that fixes a size with a number (and not `none`, a percentage or a token). */
export function isLiteralWidth(value: string): boolean {
  const v = value.replace(/var\(--[\w-]+\)/g, '').trim();
  return /\d+(\.\d+)?(rem|px|ch|em|vw|vh|dvh)\b/.test(v);
}

const css = files(SRC).filter((path) => path.endsWith('.css'));

const literalWidths = css.flatMap((path) =>
  declarations(readFileSync(path, 'utf8'))
    .filter((d) => d.property === 'max-width' && isLiteralWidth(d.value))
    .map((d) => `${rel(path)} | ${d.selector} | ${d.value}`),
);

/** Blocks inside a page, never the page itself; the reason is the comment above each group. */
const ALLOWED = new Set<string>([
  // Forms, fields and list items inside a page.
  'components/adult/AdultBlocks.module.css | .item | 36rem',
  'components/app/app.module.css | .formNarrow | 34rem',
  'components/app/Passkeys.module.css | .add | 34rem',
  'components/app/Passkeys.module.css | .manageForms | 34rem',
  'components/app/TwoFactorSetup.module.css | .stack | 34rem',
  'components/cruising/Cruising.module.css | .mapToolbar > .search | 24rem',
  'components/cruising/Cruising.module.css | .reviewForm | 36rem',
  'components/cruising/Cruising.module.css | .profileActions | 36rem',
  'components/cruising/Cruising.module.css | .presence | 36rem',
  'components/cruising/Cruising.module.css | .blockItem | 36rem',
  'components/cruising/Cruising.module.css | .search | 36rem',
  'components/cruising/Cruising.module.css | .mapControls .tagFilterList | 40rem',
  'components/cruising/CruisingCard.module.css | .panel | 44rem',
  'components/cruising/CruisingCommunity.module.css | .inlineForm | 28rem',
  'components/cruising/CruisingCommunity.module.css | .disclosure | 36rem',
  'components/cruising/CruisingRooms.module.css | .report | 28rem',
  'components/cruising/CruisingSafety.module.css | .contactItem | 40rem',
  "components/ui/FilterBar.module.css | .bar > div:has(input[type='search']) | 26rem",
  // Text measures: a paragraph, a lead, a label.
  'components/app/app.module.css | .lead | 44rem',
  'components/cruising/Cruising.module.css | .mapHelp > p | 48rem',
  'components/cruising/CruisingTour.module.css | .suggestion > :last-child | 12rem',
  'components/neoqlick/neoqlick.module.css | .heroTitle | 16ch',
  'components/neoqlick/neoqlick.module.css | .lead | 34rem',
  'components/neoqlick/neoqlick.module.css | .band p | 34rem',
  'components/neoqlick/neoqlick.module.css | .citiesLead | 34rem',
  'components/swipe/composer/Composer.module.css | .note | 22rem',
  'components/swipe/Flash.module.css | .circleName | 6.25rem',
  'components/swipe/Flash.module.css | .viewerText | 34ch',
  'components/swipe/FlashViewer.module.css | .cardText | 20rem',
  'components/swipe/FlashViewer.module.css | .warning | 20rem',
  'components/swipe/FlashViewer.module.css | .errorText | 20rem',
  'components/swipe/Live.module.css | .notice p | 36ch',
  'components/swipe/Live.module.css | .ringName | 5.5rem',
  'components/videochat/VideochatRoom.module.css | .statusHint | 26rem',
  // Dialogs, drawers and cards that hold one task.
  'components/app/app.module.css | .replyPicker | 22rem',
  'components/layout/AppMenu.module.css | .drawer | 100vw',
  'components/swipe/composer/Composer.module.css | .dialog | 22rem',
  'components/swipe/FlashViewer.module.css | .goneShell | 28rem',
  'components/videochat/VideochatRoom.module.css | .startBox | 26rem',
  'components/videochat/VideochatRoom.module.css | .dialog | 28rem',
  'components/videochat/VideochatRoom.module.css | .incoming | 22rem',
  // Media: an illustration, a preview, an ad slot, a chart, a map control.
  'components/cruising/Cruising.module.css | .hoursChart | 40rem',
  'components/cruising/Cruising.module.css | .layerControl | min(18rem, 70vw)',
  'components/cruising/CruisingMedia.module.css | .preview | min(100%, 16rem)',
  'components/landing/Landing.module.css | .art | 22rem',
  'components/landing/Landing.module.css | .art | 32rem',
  'components/videochat/AdZone.module.css | .ad | 300px',
  // Swipe deck: the tray, the rings and the card share one column as wide as the card.
  'components/swipe/Swipe.module.css | .deckColumn | 26rem',
]);

describe('page widths', () => {
  it('flags a literal and a percentage-free number, and lets a token and none pass', () => {
    expect(isLiteralWidth('40rem')).toBe(true);
    expect(isLiteralWidth('min(26rem, 90%)')).toBe(true);
    expect(isLiteralWidth('calc(100% - var(--space-2))')).toBe(false);
    expect(isLiteralWidth('var(--measure)')).toBe(false);
    expect(isLiteralWidth('none')).toBe(false);
    expect(isLiteralWidth('100%')).toBe(false);
    expect(isLiteralWidth('80%')).toBe(false);
  });

  it('only Page.module.css reads a --page-* width token', () => {
    const readers = css
      .filter((path) => !path.endsWith(join('styles', 'tokens.css')))
      .filter((path) => /var\(--page-(card|narrow|default|wide)\)/.test(readFileSync(path, 'utf8')))
      .map(rel);
    expect(readers).toEqual(['components/ui/Page.module.css']);
  });

  it('has no max-width literal outside the allow-list', () => {
    const unknown = literalWidths.filter((entry) => !ALLOWED.has(entry));
    expect(
      unknown,
      'A page takes its width from <Page width="…">. A block inside a page may have its own: add it to ALLOWED with its reason.',
    ).toEqual([]);
  });

  it('has no stale entry in the allow-list', () => {
    const found = new Set(literalWidths);
    expect([...ALLOWED].filter((entry) => !found.has(entry))).toEqual([]);
  });
});
