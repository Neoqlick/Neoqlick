import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * Nothing is drawn over a picture: no overlay with a name or a host on cards, tiles, Flashes or
 * videos. The only mention of a watermark in the code is the notice about the old marks that
 * earlier photos still carry (the `watermarked` field and the texts).
 */
const root = join(import.meta.dirname, '..');

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

describe('no overlay over the media', () => {
  const files = walk(join(root, 'src')).filter((file) => !/\.test\.tsx?$/.test(file));

  it('looks at the source files', () => {
    expect(files.length).toBeGreaterThan(100);
    expect(files.some((file) => file.endsWith('MediaTile.tsx'))).toBe(true);
    expect(files.some((file) => file.endsWith('Swipe.module.css'))).toBe(true);
  });
  const read = (pattern: RegExp) => files.filter((file) => pattern.test(file));

  it('has no watermark style in any stylesheet', () => {
    const offenders = read(/\.css$/)
      .filter((file) => /\.watermark\b/i.test(readFileSync(file, 'utf8')))
      .map((file) => file.slice(root.length + 1));
    expect(offenders).toEqual([]);
  });

  it('draws no watermark element and builds no watermark text in a component or a helper', () => {
    const offenders = read(/\.tsx?$/)
      .filter((file) =>
        /styles\.watermark|watermarkText|watermark=\{/.test(readFileSync(file, 'utf8')),
      )
      .map((file) => file.slice(root.length + 1));
    expect(offenders).toEqual([]);
  });
});
