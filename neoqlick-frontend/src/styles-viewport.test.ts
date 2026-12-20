import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A full-screen layer (the Flash viewer, Live, the photo dialog, the menu drawer) is sized in
 * `dvh`, the viewport that follows the browser's bars on iOS and Android, never in `vh`, which is
 * as tall as the screen with the bars away and slides the controls under them. A browser without
 * `dvh` drops the whole declaration, so each one has its `vh` twin right before it, and a bare `vh`
 * has its `dvh` right after. (`svh` is the small viewport on purpose and needs neither.) Read from
 * the sources, as text.
 */
const SRC = import.meta.dirname;

const sheets = readdirSync(SRC, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith('.css'))
  .map((entry) => join(entry.parentPath, entry.name));

type Declaration = { prop: string; value: string; line: number };

function declarations(sheet: string): Declaration[] {
  const css = readFileSync(sheet, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (comment) =>
    comment.replace(/[^\n]/g, ' '),
  );
  return css
    .split('\n')
    .map((text, index) => ({ text, line: index + 1 }))
    .flatMap(({ text, line }) => {
      const match = /^\s*([\w-]+):\s*(.+?);\s*$/.exec(text);
      return match ? [{ prop: match[1]!, value: match[2]!, line }] : [];
    });
}

describe('viewport units', () => {
  it('reads the sheets', () => {
    expect(sheets.length).toBeGreaterThan(40);
  });

  for (const sheet of sheets) {
    const file = sheet.slice(SRC.length + 1);
    const all = declarations(sheet);
    const withUnit = all.filter((declaration) => /\d(d?vh)\b/.test(declaration.value));
    if (withUnit.length === 0) continue;

    it(`${file}: every dvh has a vh twin before it and every vh a dvh after it`, () => {
      const faults: string[] = [];
      for (const declaration of withUnit) {
        const at = all.indexOf(declaration);
        if (/\ddvh\b/.test(declaration.value)) {
          const twin = declaration.value.replace(/(\d)dvh\b/g, '$1vh');
          const before = all[at - 1];
          if (before?.prop !== declaration.prop || before.value !== twin) {
            faults.push(
              `line ${declaration.line}: ${declaration.prop} has dvh and no vh before it`,
            );
          }
        } else {
          const twin = declaration.value.replace(/(\d)vh\b/g, '$1dvh');
          const after = all[at + 1];
          if (after?.prop !== declaration.prop || after.value !== twin) {
            faults.push(`line ${declaration.line}: ${declaration.prop} has vh and no dvh after it`);
          }
        }
      }
      expect(faults).toEqual([]);
    });
  }
});
