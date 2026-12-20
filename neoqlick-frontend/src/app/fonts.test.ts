import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readWoff2 } from '../../test/woff2';

const SRC = join(import.meta.dirname, '..');
const FONTS = join(SRC, 'assets', 'fonts');
const SOURCE = readFileSync(join(import.meta.dirname, 'fonts.ts'), 'utf8');

/** The `localFont({ … })` call that loads `file`: its options, as text. */
function call(file: string): string {
  const at = SOURCE.indexOf(`'../assets/fonts/${file}'`);
  if (at < 0) throw new Error(`${file} is not loaded by fonts.ts`);
  return SOURCE.slice(SOURCE.lastIndexOf('localFont(', at), SOURCE.indexOf('});', at));
}

const FILES = [
  { file: 'montserrat-latin-wght.woff2', weights: [600, 800], preload: true },
  { file: 'ibm-plex-sans-latin-wght.woff2', weights: [400, 700], preload: true },
  { file: 'jetbrains-mono-latin-wght.woff2', weights: [400, 700], preload: false },
] as const;

function walk(dir: string, accept: (name: string) => boolean): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return walk(path, accept);
    return accept(entry.name) ? [path] : [];
  });
}

/** Every message of the six languages, as one string. */
const MESSAGES = ['en', 'es', 'fr', 'de', 'it', 'pt']
  .map((locale) => readFileSync(join(SRC, 'messages', `${locale}.json`), 'utf8'))
  .join('\n');

/**
 * The characters a message may use that the brand fonts must draw: Latin letters and Latin-1,
 * the typographic punctuation (dashes, quotes, ellipsis, guillemets) and the euro, trade mark and
 * minus signs. Arrows, shapes and emoji are not in them: they come from the system's symbol fonts.
 */
function mustBeDrawn(code: number): boolean {
  return (
    (code >= 0x20 && code <= 0x24f) ||
    (code >= 0x2013 && code <= 0x2026) ||
    code === 0x2039 ||
    code === 0x203a ||
    code === 0x20ac ||
    code === 0x2122 ||
    code === 0x2212
  );
}

describe.each(FILES)('font file $file', ({ file, weights, preload }) => {
  const info = readWoff2(join(FONTS, file));

  it('draws every character of the six languages', () => {
    const missing = [...new Set(MESSAGES)]
      .map((char) => char.codePointAt(0)!)
      .filter((code) => mustBeDrawn(code) && code !== 0x7f && code >= 0x20)
      .filter((code) => !(code >= 0x7f && code <= 0x9f))
      .filter((code) => !info.codePoints.has(code))
      .map((code) => `U+${code.toString(16).toUpperCase().padStart(4, '0')}`);
    expect(missing).toEqual([]);
  });

  it('draws the letters of Spanish, French, German, Italian and Portuguese', () => {
    const letters = 'áéíóúüñ¿¡àâçèêëîïôùûœÿäößÀÂÇÈÊËÎÏÔÙÛŒÄÖÜÁÉÍÓÚÑÃÕãõ';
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
    expect(options).toContain("adjustFontFallback: 'Arial'");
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
