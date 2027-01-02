import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * A page's width belongs to `Page` ("Page layout" in "Brand and tokens" of the architecture). Two
 * checks read the stylesheets: no one but `Page.module.css` reads a `--page-*` token, and every
 * `max-width` with a literal number (`40rem`, `min(26rem, 90%)`), and every `width`, `min-width`
 * or `flex-basis` with a length of 20rem (320 px) or more, is on the allow-list below, which holds
 * only blocks inside a page: a card, a paragraph, a popover, a field. A page that needs a width
 * takes one of the four from `Page`; adding to the list is a decision, with its reason. (A smaller
 * `width` is an icon, an avatar or a button: not a page.)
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

/** The widths a page could be given with a literal: any `max-width`, a large `width`, `min-width` or `flex-basis`. */
const SIZED = new Set(['width', 'min-width', 'flex-basis']);
const PAGE_SIZED_PX = 320;

/** A `width`, `min-width` or `flex-basis` with a literal length of 20rem or more (`vw` and `%` are not literals). */
export function isLargeLiteral(value: string): boolean {
  const v = value.replace(/var\(--[\w-]+\)/g, '');
  for (const [, number, unit] of v.matchAll(/(\d+(?:\.\d+)?)(rem|em|px|ch)\b/g)) {
    const px = Number(number) * (unit === 'px' ? 1 : unit === 'ch' ? 8 : 16);
    if (px >= PAGE_SIZED_PX) return true;
  }
  return false;
}

const css = files(SRC).filter((path) => path.endsWith('.css'));

const literalWidths = css.flatMap((path) =>
  declarations(readFileSync(path, 'utf8'))
    .filter(
      (d) =>
        (d.property === 'max-width' && isLiteralWidth(d.value)) ||
        (SIZED.has(d.property) && isLargeLiteral(d.value)),
    )
    // `max-width` entries are `file | selector | value`; the others name their property.
    .map(
      (d) =>
        `${rel(path)} | ${d.selector} | ${d.property === 'max-width' ? '' : `${d.property}: `}${d.value}`,
    ),
);

/** Blocks inside a page, never the page itself; the reason is the comment above each group. */
const ALLOWED = new Set<string>([
  // The call page and the ring: text blocks and a card inside a full-screen layer or a corner.
  'components/calls/Call.module.css | .center | 22rem',
  'components/calls/Call.module.css | .ended | 26rem',
  'components/calls/IncomingCall.module.css | .ring | 26rem',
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
  // A place's map: nine square tiles, a block inside the page.
  'components/swipe/PlaceMap.module.css | .frame | width: min(100%, 24rem)',
  'components/videochat/VideochatRoom.module.css | .statusHint | 26rem',
  // "Tap to hear" sideways: as wide as the round buttons of its column, its words wrap.
  'components/videochat/VideochatRoom.module.css | .immersive .controls .hear | 3.5rem',
  // Dialogs, drawers and cards that hold one task.
  'components/app/app.module.css | .replyPicker | 22rem',
  'components/layout/AppMenu.module.css | .drawer | 100vw',
  'components/swipe/composer/Composer.module.css | .dialog | 22rem',
  'components/swipe/FlashViewer.module.css | .goneShell | 28rem',
  'components/videochat/VideochatRoom.module.css | .startBox | 26rem',
  'components/videochat/VideochatRoom.module.css | .dialog | 28rem',
  'components/videochat/VideochatRoom.module.css | .immersive .chat.chatOpen | width: min(24rem, 60%)',
  'components/videochat/VideochatRoom.module.css | .menu | width: min(24rem, calc(100% - 2 * var(--space-4)))',
  'components/videochat/VideochatRoom.module.css | .incoming | 22rem',
  // Media: an illustration, a preview, an ad slot, a chart, a map control.
  'components/cruising/Cruising.module.css | .hoursChart | 40rem',
  'components/cruising/Cruising.module.css | .layerControl | min(18rem, 70vw)',
  'components/cruising/CruisingMedia.module.css | .preview | min(100%, 16rem)',
  'components/landing/Landing.module.css | .art | 22rem',
  'components/landing/Landing.module.css | .art | 32rem',
  'components/videochat/AdZone.module.css | .ad | 300px',
  // `width`, `min-width` and `flex-basis` of 20rem or more: popovers, drawers, dialogs and sheets,
  // and media; never a page.
  'components/cruising/CruisingProfile.module.css | .menu | width: 22rem',
  'components/cruising/CruisingTour.module.css | .tour | width: min(35rem, calc(100vw - 2 * var(--gutter) - 2 * var(--space-3)))',
  'components/layout/AppMenu.module.css | .drawer | width: min(22.5rem, 100vw)',
  'components/layout/AppSwitcher.module.css | .panel | width: min(20rem, calc(100vw - 2rem))',
  'components/neoqlick/neoqlick.module.css | .circles | width: min(34rem, 90vw)',
  'components/shell/Shell.module.css | .sheet | width: min(26rem, calc(100vw - 2 * var(--gutter)))', // the sheet of Create
  'components/swipe/composer/Composer.module.css | .bar | width: min(100vw, max(var(--frame-w), 22.5rem))',
  'components/swipe/composer/Composer.module.css | .shareDock | width: min(100vw, max(var(--frame-w), 22.5rem))',
  'components/swipe/composer/Composer.module.css | .tray | width: min(100%, 40rem)', // a tray over the editor, like the sheet
  'components/swipe/composer/Composer.module.css | .textTools | width: min(100%, 40rem)', // the text layer's controls
  'components/swipe/Highlights.module.css | .editor | width: min(32rem, calc(100vw - 2 * var(--space-4)))',
  'components/swipe/PhotoCropper.module.css | .window | width: min(100%, 22rem, calc(55vh * var(--crop-w, 3) / var(--crop-h, 4)))',
  'components/swipe/PhotoCropper.module.css | .window | width: min(100%, 22rem, calc(55dvh * var(--crop-w, 3) / var(--crop-h, 4)))',
  'components/swipe/PhotoCropper.module.css | .controls | width: min(100%, 22rem)',
  'components/swipe/ProfileDialog.module.css | .dialog | width: min(32rem, calc(100% - 2 * var(--space-4)))',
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

  it('flags a large width, min-width and flex-basis, and lets an icon-sized one pass', () => {
    expect(isLargeLiteral('22rem')).toBe(true);
    expect(isLargeLiteral('min(100vw, 40rem)')).toBe(true);
    expect(
      isLargeLiteral('min(100%, 22rem, calc(55dvh * var(--crop-w, 3) / var(--crop-h, 4)))'),
    ).toBe(true);
    expect(isLargeLiteral('320px')).toBe(true);
    expect(isLargeLiteral('40ch')).toBe(true);
    expect(isLargeLiteral('44px')).toBe(false);
    expect(isLargeLiteral('12rem')).toBe(false);
    expect(isLargeLiteral('100%')).toBe(false);
    expect(isLargeLiteral('var(--page-narrow)')).toBe(false);
  });

  it('only Page.module.css reads a --page-* width token', () => {
    const readers = css
      .filter((path) => !path.endsWith(join('styles', 'tokens.css')))
      .filter((path) => /var\(--page-(card|narrow|default|wide)\)/.test(readFileSync(path, 'utf8')))
      .map(rel);
    expect(readers).toEqual(['components/ui/Page.module.css']);
  });

  it('has no page-sized width literal outside the allow-list', () => {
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
