import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * Buttons keep their own width ("Buttons" in "Brand and tokens" of the architecture). Two checks
 * read the source: no stylesheet makes a button, or the row of actions it sits in, stretch to its
 * container, and no button takes a `block` prop (there is none: only a menu row is full width). The
 * allow-lists below are the permitted cases; adding to one is a decision, with its reason.
 */

const SRC = join(import.meta.dirname, '..', '..');

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? files(path) : [path];
  });
}

const rel = (path: string) => relative(SRC, path).split(sep).join('/');

type Finding = { selector: string; declaration: string; media: string };

/** Selectors that style a button or the row of actions around it. */
const BUTTONISH =
  /button|btn|submit|actions?\b|cta\b|primary|secondary|ghost|danger|pill|\.next\b|\.send\b/i;

/** What stretches a box to its container (as a declaration `property: value`). */
function isStretch(property: string, value: string): boolean {
  const v = value.trim().toLowerCase();
  const full = /^(100%|calc\(\s*100%[^)]*\))$/;
  if (property === 'width' || property === 'inline-size' || property === 'min-width')
    return full.test(v);
  if (property === 'min-inline-size') return full.test(v);
  if (property === 'flex-basis') return full.test(v);
  if (property === 'align-self' || property === 'justify-self' || property === 'align-items')
    return v === 'stretch';
  if (property === 'place-self' || property === 'place-items') return /\bstretch\b/.test(v);
  if (property === 'flex') return v === 'auto' || /^[1-9]\d*(\s|$)/.test(v) || /\s100%$/.test(v);
  if (property === 'flex-grow') return Number(v) >= 1;
  return false;
}

/**
 * The stretching declarations of a stylesheet whose selector looks like a button's (or of every
 * selector, for the button stylesheet itself).
 */
export function stretching(css: string, everySelector = false): Finding[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const found: Finding[] = [];
  const stack: string[] = [];
  let buffer = '';
  for (const char of source) {
    if (char === '{') {
      stack.push(buffer.trim().replace(/\s+/g, ' '));
      buffer = '';
    } else if (char === '}') {
      const selector = stack.pop() ?? '';
      const ats = stack.filter((entry) => entry.startsWith('@'));
      if (!selector.startsWith('@') && !ats.some((at) => /^@(keyframes|font-face)/.test(at))) {
        const selectors = selector.split(',').map((one) => one.trim());
        if (everySelector || selectors.some((one) => BUTTONISH.test(one))) {
          for (const declaration of buffer.split(';')) {
            const [property, ...rest] = declaration.split(':');
            if (
              property &&
              rest.length &&
              isStretch(property.trim().toLowerCase(), rest.join(':'))
            ) {
              found.push({
                selector,
                declaration: `${property.trim()}: ${rest.join(':').trim()}`,
                media: ats.join(' '),
              });
            }
          }
        }
      }
      buffer = '';
    } else {
      buffer += char;
    }
  }
  return found;
}

/**
 * The stretching rules that stay, each with why. A key is `file | selector | declaration`; the
 * media condition is given when the rule only holds there.
 */
const ALLOWED: Record<string, string> = {
  'components/cruising/Cruising.module.css | button.marker | width: 100%':
    'a map pin fills the box of its Leaflet icon, it is not a button of the page',
  'components/cruising/Cruising.module.css | .searchItem | width: 100%':
    'a result of the map search is a row of a list, like a menu row',
  'components/swipe/MyPhotos.module.css | .tile | width: 100%':
    'a photo tile fills its cell of the grid; it is a picture, not a labelled button',
  "components/ui/FilterBar.module.css | .bar > div:not(.actions), .bar > div:has(input[type='search']) | flex: 1 1 100%":
    'the fields of a filter bar take the row on a phone; its actions are not in the selector',
};

describe('no stylesheet stretches a button', () => {
  const unlisted: string[] = [];
  for (const path of files(SRC).filter((one) => one.endsWith('.css'))) {
    if (rel(path) === 'components/ui/Button.module.css') continue;
    for (const finding of stretching(readFileSync(path, 'utf8'))) {
      const key = `${rel(path)} | ${finding.selector.replace(/\s*,\s*/g, ', ')} | ${finding.declaration}`;
      if (!(key in ALLOWED)) unlisted.push(`${key}${finding.media ? `  [${finding.media}]` : ''}`);
    }
  }

  it('has no width: 100%, stretch or flex: 1 on a button class or an actions row', () => {
    expect(unlisted).toEqual([]);
  });

  it('stretches nothing in Button.module.css but the menu row', () => {
    const findings = stretching(
      readFileSync(join(SRC, 'components/ui/Button.module.css'), 'utf8'),
      true,
    );
    expect(findings).toEqual([{ selector: '.menuRow', declaration: 'width: 100%', media: '' }]);
  });

  it('every allowed rule still exists (a stale entry is removed)', () => {
    const present = new Set<string>();
    for (const path of files(SRC).filter((one) => one.endsWith('.css'))) {
      for (const finding of stretching(readFileSync(path, 'utf8'), true)) {
        present.add(
          `${rel(path)} | ${finding.selector.replace(/\s*,\s*/g, ', ')} | ${finding.declaration}`,
        );
      }
    }
    const stale = Object.keys(ALLOWED).filter((key) => !present.has(key));
    expect(stale).toEqual([]);
  });
});

/**
 * The classes of a stylesheet that the file puts on a raw `<button>` (not `Button`): the names
 * are not all button-like, so the selector pattern of the first check would miss them.
 */
export function rawButtonClasses(source: string): { sheet: string; cls: string }[] {
  const sheets = new Map<string, string>();
  for (const match of source.matchAll(/import\s+(\w+)\s+from\s+'([^']+\.module\.css)'/g)) {
    sheets.set(match[1]!, match[2]!);
  }
  const found: { sheet: string; cls: string }[] = [];
  for (const start of source.matchAll(/<button\b/g)) {
    let depth = 0;
    let end = start.index! + 7;
    for (; end < source.length; end++) {
      const char = source[end];
      if (char === '{') depth++;
      else if (char === '}') depth--;
      else if (char === '>' && depth === 0 && source[end - 1] !== '=') break;
    }
    const tag = source.slice(start.index!, end);
    for (const use of tag.matchAll(/\b(\w+)\.(\w+)\b/g)) {
      const sheet = sheets.get(use[1]!);
      if (sheet) found.push({ sheet, cls: use[2]! });
    }
  }
  return found;
}

describe('a raw <button> is not stretched by whatever its class is called', () => {
  const unlisted: string[] = [];
  for (const path of files(SRC).filter((one) => one.endsWith('.tsx') && !one.includes('.test.'))) {
    const used = rawButtonClasses(readFileSync(path, 'utf8'));
    for (const { sheet, cls } of used) {
      const cssPath = sheet.startsWith('@/') ? join(SRC, sheet.slice(2)) : join(path, '..', sheet);
      const own = new RegExp(`\\.${cls}(?![\\w-])`);
      for (const finding of stretching(readFileSync(cssPath, 'utf8'), true)) {
        if (!own.test(finding.selector)) continue;
        const key = `${rel(cssPath)} | ${finding.selector.replace(/\s*,\s*/g, ', ')} | ${finding.declaration}`;
        if (!(key in ALLOWED) && !unlisted.includes(key)) unlisted.push(key);
      }
    }
  }

  it('has no width: 100%, stretch or flex: 1 on a class of a raw button', () => {
    expect(unlisted).toEqual([]);
  });

  it('reads the classes of a raw button, whatever the arrow functions in its props', () => {
    const source =
      "import styles from './X.module.css';\n" +
      '<button type="button" className={styles.go} onClick={() => run(styles.other)}>x</button>\n' +
      '<div className={styles.box}>y</div>\n';
    expect(rawButtonClasses(source)).toEqual([
      { sheet: './X.module.css', cls: 'go' },
      { sheet: './X.module.css', cls: 'other' },
    ]);
  });
});

describe('the stretch detector', () => {
  it('finds a button or an actions row that fills its container', () => {
    expect(
      stretching(
        '@media (max-width: 30rem) { .actions { align-items: stretch; flex: 1 1 100%; } }\n' +
          '.form > button { justify-self: stretch; }\n' +
          '.save { width: 100%; }\n' +
          '.submitButton { inline-size: 100%; }\n',
      ).map((f) => `${f.selector} | ${f.declaration}`),
    ).toEqual([
      '.actions | align-items: stretch',
      '.actions | flex: 1 1 100%',
      '.form > button | justify-self: stretch',
      '.submitButton | inline-size: 100%',
    ]);
  });

  it('also finds flex: auto, a grow above 1, calc(100% - x), min-width: 100% and place-self', () => {
    expect(
      stretching(
        '.saveButton { flex: auto; }\n' +
          '.sendButton { flex-grow: 2; }\n' +
          '.row .primary { width: calc(100% - 1rem); }\n' +
          '.submit { min-width: 100%; }\n' +
          '.actions { place-items: stretch; }\n' +
          '.cta { place-self: stretch; }\n',
      ).map((f) => `${f.selector} | ${f.declaration}`),
    ).toEqual([
      '.saveButton | flex: auto',
      '.sendButton | flex-grow: 2',
      '.row .primary | width: calc(100% - 1rem)',
      '.submit | min-width: 100%',
      '.actions | place-items: stretch',
      '.cta | place-self: stretch',
    ]);
  });

  it('leaves a button at its own width alone', () => {
    expect(
      stretching(
        '.form > button { justify-self: start; }\n' +
          '.actions { display: flex; flex-wrap: wrap; align-items: center; }\n' +
          '.image { width: 100%; }\n' +
          '@keyframes pulse { from { width: 100%; } }\n',
      ),
    ).toEqual([]);
  });
});

/** A `block` prop on a Button or SubmitButton, or `block` in the options of buttonClassName. */
export function passesBlock(source: string): boolean {
  return (
    /<(?:SubmitButton|Button)\b[^<>]*?\sblock\b(?!\s*=\s*\{\s*false)/.test(source) ||
    /buttonClassName\(\{[^}]*\bblock\b/.test(source)
  );
}

describe('there is no block button', () => {
  it('is passed by no file', () => {
    const using = files(SRC)
      .filter((path) => /\.tsx?$/.test(path) && !path.includes('.test.'))
      .filter((path) => passesBlock(readFileSync(path, 'utf8')))
      .map(rel)
      .sort();
    expect(using).toEqual([]);
  });

  it('spots the prop on a button and in buttonClassName', () => {
    expect(passesBlock('<SubmitButton block pendingLabel={t("x")}>')).toBe(true);
    expect(passesBlock('<Button variant="secondary" block onClick={go}>')).toBe(true);
    expect(passesBlock('buttonClassName({ block: true })')).toBe(true);
    expect(passesBlock('<SubmitButton size="sm" pendingLabel={t("x")}>')).toBe(false);
    expect(passesBlock('item.scrollIntoView({ block: "nearest" })')).toBe(false);
  });

  it('leaves the button stylesheet only the menu row', () => {
    expect(readFileSync(join(SRC, 'components/ui/Button.module.css'), 'utf8')).not.toMatch(
      /\.block\b/,
    );
  });
});

/**
 * The buttons of the Flash composer, Live, the chats, the match row, the Flash viewer and the
 * calls are `Button`: their stylesheets keep no button look of their own. A class named here may
 * come back only as a placement (not in this list), never as a second set of buttons.
 */
const MOVED: Record<string, string[]> = {
  'components/swipe/composer/Composer.module.css': [
    'round',
    'pill',
    'next',
    'filter',
    'primary',
    'secondary',
  ],
  'components/swipe/Live.module.css': ['primary', 'ghost', 'danger', 'stageControl'],
  'components/swipe/LiveRoom.module.css': [
    'primary',
    'secondary',
    'ghost',
    'danger',
    'stageControl',
  ],
  'components/swipe/FlashViewer.module.css': [
    'primary',
    'secondary',
    'ghost',
    'danger',
    'iconButton',
    'replySend',
    'rowBlock',
    'rowCancel',
    'rowMenuButton',
  ],
  'components/videochat/VideochatRoom.module.css': ['primary', 'secondary', 'danger', 'like'],
  'components/cruising/Cruising.module.css': ['sendButton'],
  'components/swipe/Swipe.module.css': ['matchProfile'],
};

/** The class names a stylesheet defines (every `.name` of every selector). */
export function classesDefined(css: string): Set<string> {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const names = new Set<string>();
  for (const block of source.matchAll(/([^{}]+)\{/g)) {
    if (block[1]!.trim().startsWith('@')) continue;
    for (const name of block[1]!.matchAll(/\.([A-Za-z_][\w-]*)/g)) names.add(name[1]!);
  }
  return names;
}

describe('the moved buttons keep no stylesheet of their own', () => {
  for (const [sheet, names] of Object.entries(MOVED)) {
    it(`${sheet} defines none of ${names.join(', ')}`, () => {
      const defined = classesDefined(readFileSync(join(SRC, sheet), 'utf8'));
      expect(names.filter((name) => defined.has(name))).toEqual([]);
    });
  }

  it('the composer has raw <button>s only where Button cannot be: the shutter, the elements, the emoji, the colours and the sizes', () => {
    const raw = files(join(SRC, 'components/swipe/composer'))
      .filter((path) => path.endsWith('.tsx') && !path.includes('.test.'))
      .flatMap((path) =>
        [...readFileSync(path, 'utf8').matchAll(/<button\b/g)].map(() => rel(path)),
      );
    // An element over the frame, an emoji and a time of the tray (two lists), a colour swatch and
    // a brush size (a dot), a person of the mention picker and a place of the place picker (a row of the list) and the emoji of a
    // slider are not buttons of the Button kind: they carry no label box, they are the thing itself.
    expect(raw).toEqual([
      'components/swipe/composer/CameraStep.tsx',
      'components/swipe/composer/DrawPanel.tsx',
      'components/swipe/composer/DrawPanel.tsx',
      'components/swipe/composer/ElementsLayer.tsx',
      'components/swipe/composer/MentionPicker.tsx',
      'components/swipe/composer/PlacePicker.tsx',
      'components/swipe/composer/StickerLayer.tsx',
      'components/swipe/composer/StickerTray.tsx',
      'components/swipe/composer/StickerTray.tsx',
      'components/swipe/composer/TextLayer.tsx',
    ]);
  });

  it('the call controls and the chat send buttons are Button, not a raw <button>', () => {
    const call = readFileSync(join(SRC, 'components/videochat/CallScreen.tsx'), 'utf8');
    const group = readFileSync(join(SRC, 'components/videochat/GroupCall.tsx'), 'utf8');
    for (const source of [call, group]) {
      expect(source).not.toMatch(
        /<button\b[^>]*\bclassName=\{(?:styles|room)\.(primary|secondary|danger|like)\}/,
      );
    }
    for (const chat of [
      'components/swipe/SwipeChat.tsx',
      'components/cruising/CruisingChat.tsx',
      'components/cruising/RoomChat.tsx',
    ]) {
      expect(readFileSync(join(SRC, chat), 'utf8'), chat).toMatch(/<Button\b[^>]*type="submit"/);
    }
  });

  it('sound, camera and full screen are round icon buttons with a name and a tooltip', () => {
    for (const [file, count] of [
      ['components/videochat/CallScreen.tsx', 7],
      ['components/videochat/GroupCall.tsx', 2],
    ] as const) {
      const source = readFileSync(join(SRC, file), 'utf8');
      const icon = source
        .split('<Button')
        .slice(1)
        .map((part) => part.split(/\n\s*>\n/)[0]!)
        .filter((tag) => /\biconOnly\b/.test(tag));
      expect(icon.length, file).toBeGreaterThanOrEqual(count);
      for (const tag of icon) {
        expect(tag, file).toMatch(/aria-label=/);
        expect(tag, file).toMatch(/\btitle=/);
      }
    }
  });

  it('the class finder reads every class of every selector and leaves at-rules alone', () => {
    expect(
      [
        ...classesDefined(
          '.a, .b:hover { x: y; }\n@media (min-width: 40rem) { .c .d > .e { x: y; } }\n@keyframes k { from { x: y; } }',
        ),
      ].sort(),
    ).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
});
