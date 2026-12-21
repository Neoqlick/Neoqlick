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
  /** The at-rules it sits in (`@media ...`), empty at the top level. */
  context: string;
};

const declarationsOf = (body: string): Record<string, string> =>
  Object.fromEntries(
    body
      .split(';')
      .map((line) => line.split(/:(.*)/s).map((part) => part.trim()))
      .filter(([name, value]) => name && value)
      .map(([name, value]) => [name, value]),
  ) as Record<string, string>;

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
        out.push({ selector, declarations: declarationsOf(body), context });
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
        const merged: Record<string, string> = { ...base };
        for (const one of cascade) Object.assign(merged, one.declarations);
        if (extra) Object.assign(merged, extra.declarations);
        const background = colour(merged.background ?? merged['background-color'], night);
        const text = colour(merged.color, '#ffffff');
        expect(
          contrast(text, background),
          `${style} ${extra?.selector ?? ''}: ${text} on ${background}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    },
  );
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
