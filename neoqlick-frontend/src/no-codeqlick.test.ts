import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * Neoqlick is its own brand: the word "codeqlick" appears nowhere in the app, its messages, its
 * public files or, once built, its output. The Codeqlick company has its own repository.
 */
const root = process.cwd();
const TEXT = /\.(tsx?|css|json|js|mjs|html|txt|svg|md|webmanifest|map|rsc|body|meta)$/i;
const SKIP_DIRS = new Set(['node_modules', 'cache', 'diagnostics']);

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    if (SKIP_DIRS.has(name)) return [];
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

function offenders(files: string[]): string[] {
  return files
    .filter((file) => TEXT.test(file) && !/no-codeqlick\.(test|spec)\.ts$/.test(file))
    .filter((file) => /codeqlick/i.test(readFileSync(file, 'utf8')))
    .map((file) => file.slice(root.length + 1));
}

describe('no Codeqlick in Neoqlick', () => {
  it('is not in the source, the messages or the public files', () => {
    const files = [
      ...walk(join(root, 'src')),
      ...walk(join(root, 'public')),
      ...walk(join(root, 'e2e')),
    ].filter((file) => !/\.test\.tsx?$/.test(file) || file.includes('/e2e/'));
    // The unit tests may name the word to forbid it (this very file, the manifest and cruising
    // checks); everything else may not.
    expect(offenders(files)).toEqual([]);
  });

  it('is not in the package files', () => {
    for (const file of ['package.json', 'next.config.ts', 'Dockerfile', '.env.example']) {
      expect(readFileSync(join(root, file), 'utf8'), file).not.toMatch(/codeqlick/i);
    }
  });

  it.skipIf(!existsSync(join(root, '.next', 'server')))(
    'is not in the built output (after `next build`)',
    () => {
      const files = [
        ...walk(join(root, '.next', 'server')),
        ...walk(join(root, '.next', 'static')),
      ];
      expect(offenders(files)).toEqual([]);
    },
    // A full scan of a real build reads thousands of files: far over the default 5 s.
    120_000,
  );
});
