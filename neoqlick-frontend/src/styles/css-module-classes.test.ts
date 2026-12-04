import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(import.meta.dirname, '..');

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? files(path) : [path];
  });
}

describe('CSS Modules', () => {
  it('every class a component reads exists in the module it imports', () => {
    const missing: string[] = [];
    for (const file of files(SRC).filter(
      (path) => path.endsWith('.tsx') && !path.includes('.test.'),
    )) {
      const source = readFileSync(file, 'utf8');
      for (const match of source.matchAll(/import (\w+) from '([^']+\.module\.css)'/g)) {
        const [, name, spec] = match;
        const cssPath = spec!.startsWith('@/')
          ? join(SRC, spec!.slice(2))
          : join(dirname(file), spec!);
        const css = readFileSync(cssPath, 'utf8');
        const defined = new Set([...css.matchAll(/\.([A-Za-z_][\w-]*)/g)].map((m) => m[1]));
        const used = new Set(
          [
            ...source
              .replace(/^import .*$/gm, '')
              .matchAll(new RegExp(`\\b${name}\\.([A-Za-z_]\\w*)`, 'g')),
          ].map((m) => m[1]!),
        );
        for (const cls of used) {
          if (!defined.has(cls))
            missing.push(`${relative(SRC, file).split(sep).join('/')}: ${cls}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});
