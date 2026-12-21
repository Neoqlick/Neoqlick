import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { luminance } from '@/lib/flash-composer/blocks';

const source = readFileSync(join(import.meta.dirname, 'Composer.module.css'), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
);
const tokens = readFileSync(join(import.meta.dirname, '../../../styles/tokens.css'), 'utf8');

const token = (name: string): string => {
  const match = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(tokens);
  if (!match) throw new Error(`--${name} is not a plain colour in tokens.css`);
  return match[1]!;
};

type Rule = {
  /** One selector of the rule's list. */
  selector: string;
  declarations: Record<string, string>;
  /** The same declarations in source order, each one as written (a name may come twice). */
  ordered: [string, string][];
  /** The at-rules it sits in (`@media ...`), empty at the top level. */
  context: string;
};

const orderedOf = (body: string): [string, string][] =>
  body
    .split(';')
    .map((line) => line.split(/:(.*)/s).map((part) => part.trim()))
    .filter(([name, value]) => name && value)
    .map(([name, value]) => [name!, value!]);

const declarationsOf = (body: string): Record<string, string> =>
  Object.fromEntries(orderedOf(body));

/** Every rule of the stylesheet, one per selector, those inside `@media` and the like included. */
function rulesOf(text: string, context = ''): Rule[] {
  const out: Rule[] = [];
  let from = 0;
  for (;;) {
    const open = text.indexOf('{', from);
    if (open === -1) return out;
    const prelude = text.slice(from, open).trim();
    let depth = 1;
    let at = open + 1;
    while (at < text.length && depth > 0) {
      if (text[at] === '{') depth += 1;
      else if (text[at] === '}') depth -= 1;
      at += 1;
    }
    const body = text.slice(open + 1, at - 1);
    if (prelude.startsWith('@')) out.push(...rulesOf(body, `${context} ${prelude}`.trim()));
    else {
      for (const selector of prelude.split(',').map((one) => one.trim())) {
        out.push({
          selector,
          declarations: declarationsOf(body),
          ordered: orderedOf(body),
          context,
        });
      }
    }
    from = at;
  }
}

const css = rulesOf(source);

/** The declarations of the rule with exactly this selector. */
function rule(selector: string): Record<string, string> {
  const found = css.find((one) => one.selector === selector && one.context === '');
  if (!found) throw new Error(`no rule for ${selector}`);
  return found.declarations;
}

const colour = (value: string | undefined, fallback: string): string => {
  if (value === undefined || value === 'transparent') return fallback;
  const named = /^var\(--([\w-]+)\)$/.exec(value);
  // A mix or a literal cannot be measured here: it has to be a token, or the test says so.
  if (!named) throw new Error(`${value} is not a plain token colour`);
  return token(named[1]!);
};

const contrast = (a: string, b: string): number => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
};

/**
 * The background the layers of rules end with, in source order: `background` and `background-color`
 * both set it, so whichever comes last (in its rule or in a later one) is the one that shows.
 */
export function backgroundOf(layers: readonly Rule[]): string | undefined {
  let value: string | undefined;
  for (const layer of layers) {
    for (const [name, one] of layer.ordered) {
      if (name === 'background' || name === 'background-color') value = one;
    }
  }
  return value;
}

const COLOUR_PROPERTIES = ['color', 'background', 'background-color'] as const;
const night = token('color-night');

/** Every rule whose selector starts with one of these, in any state, query or order. */
const startingWith = (...prefixes: string[]): Rule[] =>
  css.filter((one) => prefixes.some((prefix) => one.selector.startsWith(prefix)));

describe('the colours of what carries text on the dark composer', () => {
  // The time choices of the tray, and the drawing tools' hint: text on the night layer.
  const carrying = startingWith('.timeChoice', '.drawHint', '.sizeChoice');

  it('finds the rules it is about (a renamed class must not make this pass by finding none)', () => {
    expect(carrying.some((one) => one.selector === '.timeChoice')).toBe(true);
    expect(carrying.some((one) => one.selector === ".timeChoice[data-style='pill']")).toBe(true);
    expect(carrying.some((one) => one.selector === '.drawHint')).toBe(true);
  });

  it.each(
    carrying.flatMap((one) =>
      COLOUR_PROPERTIES.filter((name) => one.declarations[name] !== undefined).map(
        (name) => [`${one.context} ${one.selector} { ${name} }`.trim(), one, name] as const,
      ),
    ),
  )('%s is a plain token, so its contrast can be measured', (_, one, name) => {
    expect(() => colour(one.declarations[name], night)).not.toThrow();
  });
});

describe('the time choices of the tray', () => {
  const choices = startingWith('.timeChoice');
  const base = rule('.timeChoice');

  it.each(['plain', 'pill', 'mono'])(
    '%s is readable in every state it can be in: at least 4.5 to 1',
    (style) => {
      const mine = choices.filter(
        (one) => !one.selector.includes('[data-style=') || one.selector.includes(`'${style}'`),
      );
      const cascade = mine.filter((one) => !one.selector.includes(':'));
      const states = mine.filter((one) => one.selector.includes(':'));
      // The rest state, then each state rule laid over it (hover, focus, in a query).
      for (const extra of [undefined, ...states]) {
        const layers = extra ? [...cascade, extra] : cascade;
        const merged: Record<string, string> = { ...base };
        for (const one of layers) Object.assign(merged, one.declarations);
        const background = colour(backgroundOf(layers), night);
        const text = colour(merged.color, '#ffffff');
        expect(
          contrast(text, background),
          `${style} ${extra?.selector ?? ''}: ${text} on ${background}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    },
  );
});

describe('the cascade of a background', () => {
  const layers = (text: string) => rulesOf(text);

  it('takes the later of background and background-color within one rule', () => {
    expect(backgroundOf(layers('.a { background: var(--x); background-color: var(--y); }'))).toBe(
      'var(--y)',
    );
    expect(backgroundOf(layers('.a { background-color: var(--y); background: var(--x); }'))).toBe(
      'var(--x)',
    );
  });

  it('takes the one of a later rule, whichever of the two properties it uses', () => {
    expect(
      backgroundOf(layers('.a { background: var(--x); } .a:hover { background-color: var(--y); }')),
    ).toBe('var(--y)');
    expect(
      backgroundOf(layers('.a { background-color: var(--x); } .a:hover { background: var(--y); }')),
    ).toBe('var(--y)');
  });

  it('keeps the earlier one when nothing later sets a background', () => {
    expect(backgroundOf(layers('.a { background: var(--x); } .a:hover { color: red; }'))).toBe(
      'var(--x)',
    );
  });
});

describe('the hint of the drawing tools', () => {
  it('is readable on the night layer: at least 4.5 to 1', () => {
    const hint = rule('.drawHint');
    expect(contrast(colour(hint.color, '#ffffff'), night)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('the hit area of an element', () => {
  it('is at least 44 px across on the screen, however small the element is scaled', () => {
    const inset = rule('.element::before').inset ?? '';
    // 14 px around it, or enough to make 44 px: a side never gets less than 22 px minus half of itself.
    expect(inset.replace(/\s+/g, '')).toBe(
      'min(calc(-14px*var(--inverse-scale,1)),calc(50%-22px*var(--inverse-scale,1)))',
    );
  });
});

describe('the size choices of the drawing tools', () => {
  it('are 44 px targets', () => {
    expect(rule('.sizeChoice')).toMatchObject({ width: '44px', height: '44px' });
  });
});

describe('the controls of the share step over any photo', () => {
  /** A `color-mix(in srgb, var(--token) N%, transparent)` laid over a colour. */
  const over = (value: string, under: string): string => {
    const mix = /^color-mix\(in srgb, var\(--([\w-]+)\) (\d+)%, transparent\)$/.exec(value);
    if (!mix) throw new Error(`${value} is not a token over the photo`);
    const top = token(mix[1]!);
    const share = Number(mix[2]) / 100;
    const part = (hex: string, at: number) => Number.parseInt(hex.slice(at, at + 2), 16);
    return `#${[1, 3, 5]
      .map((at) => Math.round(part(top, at) * share + part(under, at) * (1 - share)))
      .map((one) => one.toString(16).padStart(2, '0'))
      .join('')}`;
  };

  it.each(['#ffffff', '#000000', '#ff5a7a'])('read at 4.5 to 1 with %s behind them', (photo) => {
    const ground = over(rule('.shareDock').background!, photo);
    expect(contrast(colour(rule('.notice').color, ''), ground)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(colour(rule('.notice a').color, ''), ground)).toBeGreaterThanOrEqual(4.5);
    const scrim = /--scrim-strong:\s*([^;]+);/.exec(tokens)![1]!;
    expect(rule('.onceMark').background).toBe('var(--scrim-strong)');
    expect(
      contrast(colour(rule('.onceMark').color, ''), over(scrim, photo)),
    ).toBeGreaterThanOrEqual(4.5);
  });
});

describe('what shows below a full-screen layer', () => {
  const globals = readFileSync(join(import.meta.dirname, '../../../styles/globals.css'), 'utf8');
  const page = rulesOf(globals.replace(/\/\*[\s\S]*?\*\//g, ''));
  const layers = '[data-night-layer], [data-live-layer]';
  const of = (text: string) =>
    // `rulesOf` cuts a selector at its commas: the pieces of one `:has()` list carry one body.
    page.find((one) => `${one.selector}`.endsWith(text))?.declarations;

  it('is night, and nothing of the page behind is painted', () => {
    expect(globals).toContain(`html:has(${layers}) {`);
    expect(of('[data-live-layer])')).toMatchObject({ background: 'var(--color-night)' });
    expect(of('[data-live-layer]) body')).toMatchObject({
      visibility: 'hidden',
      background: 'var(--color-night)',
    });
    expect(rule('.root::backdrop')).toMatchObject({ background: 'var(--color-night)' });
  });

  it('is asked for by the composer, the Flash viewer and the Live', () => {
    const read = (path: string) => readFileSync(join(import.meta.dirname, path), 'utf8');
    expect(read('FlashComposer.tsx')).toMatch(/className=\{styles\.root\}\s+data-night-layer/);
    expect(read('../FlashViewer.tsx')).toContain('data-night-layer');
    expect(read('../LiveRoomParts.tsx')).toContain('data-live-layer=');
  });
});
