import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { routing } from '@/i18n/routing';
import { readWoff2, readWoffNames } from '../../test/woff2';

const SRC = join(import.meta.dirname, '..');
const FONTS_DIR = join(SRC, 'assets', 'fonts');
const SOURCE = readFileSync(join(import.meta.dirname, 'fonts.ts'), 'utf8');

/** The `localFont({ … })` call that loads `file`: its options, as text. */
function call(file: string): string {
  const at = SOURCE.indexOf(`'../assets/fonts/${file}'`);
  if (at < 0) throw new Error(`${file} is not loaded by fonts.ts`);
  return SOURCE.slice(SOURCE.lastIndexOf('localFont(', at), SOURCE.indexOf('});', at));
}

/** Each font is two files under one family: `latin` (preloaded where it is) and `latin-ext`. */
const FONTS = [
  { name: 'montserrat', weights: [600, 800], preload: true },
  { name: 'ibm-plex-sans', weights: [400, 700], preload: true },
  { name: 'jetbrains-mono', weights: [400, 700], preload: false },
] as const;
const FILES = FONTS.flatMap((font) => [
  { ...font, subset: 'latin', file: `${font.name}-latin-wght.woff2` },
  { ...font, subset: 'latin-ext', file: `${font.name}-latin-ext-wght.woff2`, preload: false },
]);

/** The code points of a `unicode-range` value (`U+0020-007E,U+00A0`). */
function rangeOf(value: string): Set<number> {
  const set = new Set<number>();
  for (const part of value.split(',')) {
    const [from, to = from] = part.trim().replace(/^U\+/i, '').split('-');
    for (let code = parseInt(from!, 16); code <= parseInt(to!, 16); code++) set.add(code);
  }
  return set;
}

/** The `unicode-range` that `fonts.ts` gives the file. */
function unicodeRange(file: string): Set<number> {
  const match = call(file).match(/prop: 'unicode-range',\s*value:\s*'([^']+)'/);
  if (!match) throw new Error(`${file} has no unicode-range in fonts.ts`);
  return rangeOf(match[1]!);
}

function walk(dir: string, accept: (name: string) => boolean): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return walk(path, accept);
    return accept(entry.name) ? [path] : [];
  });
}

/** Every message of every language and every legal text, as one string. */
const TEXTS = [
  ...routing.locales.map((locale) => readFileSync(join(SRC, 'messages', `${locale}.json`), 'utf8')),
  ...walk(join(SRC, 'content', 'legal'), (name) => !/\.test\.tsx?$/.test(name)).map((path) =>
    readFileSync(path, 'utf8'),
  ),
].join('\n');

/**
 * Characters that no brand font draws, on purpose: the browser takes them from the system's
 * symbol fonts, which is what an arrow, a bullet, a heart or a cross should look like anyway (a
 * brand font has none of them, so there is nothing to subset). Anything else in a text must be in
 * the files.
 */
const SYSTEM_SYMBOLS: Record<number, string> = {
  0x2190: 'left arrow: none of the three fonts has it',
  0x2192: 'right arrow: none of the three fonts has it',
  0x25cf: 'black circle (live dot in a label): not in the fonts',
  0x2665: 'heart suit: not in the fonts',
  0x2715: 'multiplication x (close): not in the fonts',
};

const hex = (code: number) => `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;

describe('what the texts need drawn', () => {
  const needed = [...new Set(TEXTS)]
    .map((char) => char.codePointAt(0)!)
    .filter((code) => code >= 0x20 && !(code >= 0x7f && code <= 0x9f) && code !== 0xad);

  it.each(FONTS)('is in a unicode-range of $name and in the file of that range', ({ name }) => {
    const drawn = FILES.filter((file) => file.name === name).map((file) => ({
      range: unicodeRange(file.file),
      cmap: readWoff2(join(FONTS_DIR, file.file)).codePoints,
    }));
    const missing = needed
      .filter((code) => !(code in SYSTEM_SYMBOLS))
      .filter((code) => !drawn.some((face) => face.range.has(code) && face.cmap.has(code)))
      .map(hex);
    expect(missing).toEqual([]);
  });

  it('keeps every allow-listed symbol out of the fonts, so the list is true', () => {
    const inAFont = Object.keys(SYSTEM_SYMBOLS)
      .map(Number)
      .filter((code) =>
        FILES.some((file) => readWoff2(join(FONTS_DIR, file.file)).codePoints.has(code)),
      )
      .map(hex);
    expect(inAFont).toEqual([]);
  });

  it('lists only symbols a text really uses', () => {
    const used = new Set(needed);
    expect(
      Object.keys(SYSTEM_SYMBOLS)
        .map(Number)
        .filter((code) => !used.has(code))
        .map(hex),
    ).toEqual([]);
  });
});

describe('the letters of names and places beyond the seven languages', () => {
  // Polish, Czech and Slovak, Turkish, Romanian, Hungarian, Croatian, Lithuanian, Latvian.
  const letters = 'ĄąĆćĘęŁłŃńŚśŹźŻżĚěŠšŘřŽžŮůŇňŤťĎďĞğİıŞşȘșȚțŐőŰűĐđĀāĒēĪīŪūĖėĮįŲųĶķĻļŅņ';
  it.each(FONTS)('are in $name, through the latin-ext file', ({ name }) => {
    const ext = readWoff2(join(FONTS_DIR, `${name}-latin-ext-wght.woff2`)).codePoints;
    const latin = readWoff2(join(FONTS_DIR, `${name}-latin-wght.woff2`)).codePoints;
    const range = unicodeRange(`${name}-latin-wght.woff2`);
    const extRange = unicodeRange(`${name}-latin-ext-wght.woff2`);
    const missing = [...letters]
      .map((char) => char.codePointAt(0)!)
      .filter(
        (code) => !((range.has(code) && latin.has(code)) || (extRange.has(code) && ext.has(code))),
      )
      .map(hex);
    expect(missing).toEqual([]);
  });
});

describe.each(FILES)('font file $file', ({ file, weights, preload, subset }) => {
  const info = readWoff2(join(FONTS_DIR, file));

  it('is promised nothing it lacks by its unicode-range', () => {
    const lacking = [...unicodeRange(file)].filter(
      (code) => !info.codePoints.has(code) && code >= 0x20 && code !== 0xa0 && code !== 0xad,
    );
    expect(lacking.map(hex)).toEqual([]);
  });

  it('draws the letters of Spanish, French, German, Italian and Portuguese', () => {
    if (subset !== 'latin') return;
    const letters = 'áéíóúüñ¿¡àâçèêëîïôùûœäößÀÂÇÈÊËÎÏÔÙÛŒÄÖÜÁÉÍÓÚÑÃÕãõ';
    const missing = [...letters].filter((char) => !info.codePoints.has(char.codePointAt(0)!));
    expect(missing).toEqual([]);
  });

  it('keeps its weight axis to what the stylesheets use, as fonts.ts says', () => {
    expect(info.weight).not.toBeNull();
    expect([info.weight!.min, info.weight!.max]).toEqual(weights);
    expect(call(file)).toContain(`weight: '${weights[0]} ${weights[1]}'`);
  });

  it('swaps, has a metric-matched fallback and preloads only above-the-fold text', () => {
    const options = call(file);
    expect(options).toContain("display: 'swap'");
    expect(options).toContain(
      subset === 'latin' ? "adjustFontFallback: 'Arial'" : 'adjustFontFallback: false',
    );
    expect(options.includes('preload: false')).toBe(!preload);
  });
});

describe('the weights the stylesheets ask for', () => {
  const sheets = walk(SRC, (name) => name.endsWith('.css')).map((path) => ({
    name: relative(SRC, path).split(sep).join('/'),
    css: readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''),
  }));

  it('are numbers inside the 400 to 800 the three fonts cover', () => {
    const found = sheets.flatMap(({ name, css }) =>
      [...css.matchAll(/font-weight:\s*([^;}]+)/g)]
        .filter((match) => !/^\d+$/.test(match[1]!.trim()) || +match[1]! < 400 || +match[1]! > 800)
        .map((match) => `${name}: ${match[0]}`),
    );
    expect(found).toEqual([]);
  });

  it('are 600 to 800 wherever the display face is set', () => {
    const found = sheets.flatMap(({ name, css }) =>
      [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter((rule) => /font-family:\s*var\(--font-family-display\)/.test(rule[2]!))
        .flatMap((rule) => [...rule[2]!.matchAll(/font-weight:\s*(\d+)/g)])
        .filter((weight) => +weight[1]! < 600)
        .map((weight) => `${name}: ${weight[0]}`),
    );
    expect(found).toEqual([]);
  });
});

describe('fonts in the stylesheets and the pages', () => {
  const sources = walk(
    SRC,
    (name) => /\.(css|tsx?)$/.test(name) && !/\.test\.tsx?$/.test(name),
  ).map((path) => ({
    name: relative(SRC, path).split(sep).join('/'),
    text: readFileSync(path, 'utf8'),
  }));

  it('name a font only through the three family tokens', () => {
    const found = sources
      .filter(({ name }) => name.endsWith('.css') && name !== 'styles/tokens.css')
      .flatMap(({ name, text }) =>
        [...text.matchAll(/^\s*font-family:\s*([^;]+);/gm)]
          .filter(
            (match) =>
              !/^(var\(--font-family-(display|body|mono)\)|inherit)$/.test(match[1]!.trim()),
          )
          .map((match) => `${name}: ${match[0].trim()}`),
      );
    expect(found).toEqual([]);
  });

  it('load nothing from a font CDN', () => {
    const cdn =
      /fonts\.googleapis|fonts\.gstatic|use\.typekit|fast\.fonts|cdn\.jsdelivr|unpkg\.com|fonts\.bunny/i;
    expect(sources.filter(({ text }) => cdn.test(text)).map(({ name }) => name)).toEqual([]);
    expect(
      sources
        .filter(({ name }) => name.endsWith('.css'))
        .filter(({ text }) => /@import\s+(url\()?['"]?https?:/i.test(text))
        .map(({ name }) => name),
    ).toEqual([]);
  });
});

describe('the licences', () => {
  const FAMILIES: Record<string, string> = {
    montserrat: 'Montserrat',
    'ibm-plex-sans': 'IBMPlexSans',
    'jetbrains-mono': 'JetBrainsMono',
  };
  const woff2 = readdirSync(FONTS_DIR).filter((name) => name.endsWith('.woff2'));

  it.each(woff2)('ship with %s: the family’s OFL text, with its copyright line', (name) => {
    const family = Object.keys(FAMILIES).find((key) => name.startsWith(`${key}-`));
    expect(family, `${name} is of no known family`).toBeDefined();
    const licence = readFileSync(join(FONTS_DIR, `OFL-${FAMILIES[family!]}.txt`), 'utf8');
    expect(licence).toMatch(/^Copyright (© )?\d{4} /);
    expect(licence).toContain('SIL OPEN FONT LICENSE Version 1.1');
  });

  it('also sit next to the WOFF copies the share image reads', () => {
    for (const family of Object.values(FAMILIES)) {
      expect(readFileSync(join(SRC, '..', 'public', 'og-fonts', `OFL-${family}.txt`), 'utf8')).toBe(
        readFileSync(join(FONTS_DIR, `OFL-${family}.txt`), 'utf8'),
      );
    }
  });

  it('keep IBM’s own notice, Reserved Font Name included, for IBM Plex Sans', () => {
    const licence = readFileSync(join(FONTS_DIR, 'OFL-IBMPlexSans.txt'), 'utf8');
    expect(licence).toContain('Reserved Font Name "Plex"');
  });

  it.each(woff2)('put the copyright and the licence address in the name table of %s', (name) => {
    const names = readWoff2(join(FONTS_DIR, name)).names;
    expect(names.find((entry) => entry.id === 0)?.text).toMatch(/^Copyright /);
    expect(names.find((entry) => entry.id === 14)?.text).toMatch(/^https?:\/\//);
  });
});

describe('the Plex subsets', () => {
  // OFL condition 3: a Modified Version may not use the Reserved Font Name ("Plex") without IBM's
  // permission, so the subsets are named "Neoqlick Sans" and nothing in their name table says Plex.
  const files = [
    ...readdirSync(FONTS_DIR)
      .filter((name) => name.startsWith('ibm-plex-sans-') && name.endsWith('.woff2'))
      .map((name) => ({ name, names: readWoff2(join(FONTS_DIR, name)).names })),
    ...readdirSync(join(SRC, '..', 'public', 'og-fonts'))
      .filter((name) => name.startsWith('ibm-plex-sans-') && name.endsWith('.woff'))
      .map((name) => ({
        name,
        names: readWoffNames(join(SRC, '..', 'public', 'og-fonts', name)),
      })),
  ];

  it('are found', () => {
    expect(files.length).toBe(3);
  });

  it.each(files)('say nothing of Plex in the name table of $name', ({ names }) => {
    expect(names.filter((entry) => /plex/i.test(entry.text)).map((entry) => entry.text)).toEqual(
      [],
    );
    expect(names.find((entry) => entry.id === 1)?.text).toBe('Neoqlick Sans');
  });

  it('are the family the share image asks for', () => {
    const image = readFileSync(join(SRC, 'lib', 'og-image.tsx'), 'utf8');
    expect(image).toContain("name: 'Neoqlick Sans'");
    expect(image).toContain("fontFamily: 'Neoqlick Sans'");
    expect(image).not.toMatch(/IBM Plex Sans/);
  });
});
