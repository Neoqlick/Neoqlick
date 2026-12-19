import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { APP_NAMESPACES, BASE_CLIENT_NAMESPACES } from './client-namespaces';

const SRC = fileURLToPath(new URL('..', import.meta.url));
const LOCALE_DIR = join(SRC, 'app', '[locale]');

/**
 * What a host hands its Client Components (layout.tsx of each app, and the base for every other
 * page) against what the Client Components reachable from its pages read. A namespace they read
 * and the host does not hand is a missing-message error at run time; one it hands and nobody
 * reads is bytes in every page of the host.
 */
const HANDED: Record<string, readonly string[]> = {
  base: [],
  admin: APP_NAMESPACES.admin,
  cruising: APP_NAMESPACES.cruising,
  swipe: [...APP_NAMESPACES.swipe, ...APP_NAMESPACES.swipeCompose],
  videochat: APP_NAMESPACES.videochat,
};

function allSourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return allSourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const cache = new Map<string, string>();
const read = (file: string) => {
  let text = cache.get(file);
  if (text === undefined) {
    text = readFileSync(file, 'utf8');
    cache.set(file, text);
  }
  return text;
};

/** The file an import specifier names, or null for a package or a style sheet. */
function resolveImport(from: string, specifier: string): string | null {
  let base: string;
  if (specifier.startsWith('@/')) base = join(SRC, specifier.slice(2));
  else if (specifier.startsWith('.')) base = resolve(dirname(from), specifier);
  else return null;
  for (const candidate of [
    `${base}.ts`,
    `${base}.tsx`,
    join(base, 'index.ts'),
    join(base, 'index.tsx'),
    base,
  ]) {
    if (/\.tsx?$/.test(candidate) && existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

function imports(file: string): string[] {
  const found: string[] = [];
  for (const match of read(file).matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
    const target = resolveImport(file, match[1]!);
    if (target && !/\.test\.tsx?$/.test(target)) found.push(target);
  }
  return found;
}

function closure(roots: string[]): Set<string> {
  const seen = new Set<string>();
  const queue = [...roots];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    queue.push(...imports(file));
  }
  return seen;
}

/** Dotted namespaces read by Client Components: `useTranslations('A.b')`, `namespace="A.b"`. */
function namespacesRead(file: string): string[] {
  const text = read(file);
  const found: string[] = [];
  if (/^\s*['"]use client['"]/.test(text)) {
    for (const m of text.matchAll(/useTranslations\(\s*['"`]([A-Za-z.]+)/g)) found.push(m[1]!);
  }
  for (const m of text.matchAll(/namespace=["']([A-Za-z.]+)["']/g)) found.push(m[1]!);
  // A toggle used with no `namespace` prop reads its default.
  for (const m of text.matchAll(/<(PushToggle|InstallApp)\b([\s\S]*?)\/>/g)) {
    if (!/namespace=/.test(m[2]!)) {
      found.push(m[1] === 'PushToggle' ? 'Videochat.push' : 'Videochat.install');
    }
  }
  return found;
}

/** Which host a file under app/[locale] belongs to; anything else is the base. */
function hostFolders(): Record<string, string[]> {
  const out: Record<string, string[]> = {
    base: [],
    admin: [],
    cruising: [],
    swipe: [],
    videochat: [],
  };
  for (const file of allSourceFiles(LOCALE_DIR)) {
    const first = file.slice(LOCALE_DIR.length + 1).split(/[\\/]/)[0]!;
    (out[first in out && first !== 'base' ? first : 'base'] ??= []).push(file);
  }
  out.base!.push(join(SRC, 'app', 'not-found.tsx'));
  return out;
}

/** The namespaces the Client Components of a host's pages read (files only a Server Component reaches add none). */
function namespacesReadBy(host: string): Set<string> {
  const roots = hostFolders()[host]!;
  const reachable = closure(roots);
  // A 'use client' file and everything it imports run in the browser.
  const clientRoots = [...reachable].filter((f) => /^\s*['"]use client['"]/.test(read(f)));
  const inBrowser = closure(clientRoots);
  const found = new Set<string>();
  for (const file of reachable) {
    // `namespace="…"` props are passed by Server Components to the client toggles.
    const all = namespacesRead(file);
    for (const ns of all) {
      if (inBrowser.has(file) || read(file).includes(`namespace="${ns}"`)) found.add(ns);
    }
  }
  return found;
}

function covers(handed: readonly string[], read: string): boolean {
  return handed.some((h) => read === h || read.startsWith(`${h}.`));
}

describe('client messages of each host', () => {
  for (const host of Object.keys(HANDED)) {
    const handed = [...BASE_CLIENT_NAMESPACES, ...HANDED[host]!];
    const used = namespacesReadBy(host);

    it(`${host}: hands every namespace its Client Components read`, () => {
      expect([...used].filter((ns) => !covers(handed, ns)).sort()).toEqual([]);
    });

    it(`${host}: hands nothing its Client Components do not read`, () => {
      // A handed path is needed when a component reads it, or reads the namespace around it.
      const idle = HANDED[host]!.filter(
        (h) => ![...used].some((ns) => ns === h || h.startsWith(`${ns}.`)),
      );
      expect(idle).toEqual([]);
    });
  }
});
