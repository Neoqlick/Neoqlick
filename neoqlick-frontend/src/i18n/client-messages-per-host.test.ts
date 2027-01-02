import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import en from '../messages/en.json';
import {
  APP_NAMESPACES,
  BASE_CLIENT_NAMESPACES,
  SHELL_BASE_NAMESPACES,
  SHELL_NAMESPACES,
} from './client-namespaces';
import { pickMessages } from './ClientMessages';

const SRC = fileURLToPath(new URL('..', import.meta.url));
const LOCALE_DIR = join(SRC, 'app', '[locale]');
/** The app host's frame hands its own header its messages, apart from the page's: see its own test. */
const SHELL_FRAME = join(SRC, 'components', 'shell', 'ShellFrame.tsx');

/**
 * What each place hands its Client Components against what the components that run in the browser
 * (a 'use client' file and everything it imports, `dynamic()` imports included) read, following the
 * imports of its pages. A path they read and nothing hands is a raw key on the screen; one handed
 * and not read is bytes in every page. A scope is a layout (an app) or the page that wraps its own
 * `ClientMessages`; `roots` are matched against the path under `app/[locale]/`.
 */
type Scope = { roots: (path: string) => boolean; handed: readonly string[] };
const under = (folder: string) => (path: string) => path.split(/[\\/]/)[0] === folder;
const SCOPES: Record<string, Scope> = {
  // The portal, the account host and every page that hands nothing of its own.
  base: {
    roots: (path) =>
      !['admin', 'cruising', 'swipe', 'videochat'].includes(path.split(/[\\/]/)[0]!) ||
      /^admin[\\/](?!cruising[\\/](page|health[\\/]page|SpotImport[^\\/]*)\.tsx$)/.test(path),
    // The layout of the pages of none (Chats, Create) hands the ring of a call its own words.
    handed: ['Calls.ring'],
  },
  // Only the two admin pages that wrap the spot import.
  adminCruising: {
    roots: (path) => /^admin[\\/]cruising[\\/](page|health[\\/]page)\.tsx$/.test(path),
    handed: APP_NAMESPACES.admin,
  },
  cruising: { roots: under('cruising'), handed: APP_NAMESPACES.cruising },
  swipe: {
    roots: (path) => under('swipe')(path) && !/^swipe[\\/]create[\\/]/.test(path),
    handed: APP_NAMESPACES.swipe,
  },
  // The composer's page has its own provider, for the composer alone (the layout's is Swipe's).
  swipeCompose: {
    roots: (path) => /^swipe[\\/]create[\\/]/.test(path),
    handed: APP_NAMESPACES.swipeCompose,
  },
  videochat: { roots: under('videochat'), handed: APP_NAMESPACES.videochat },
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
    if (file !== SHELL_FRAME || roots.includes(file)) queue.push(...imports(file));
  }
  return seen;
}

/** Dotted namespaces a file reads: `useTranslations('A.b')`, `namespace="A.b"`. */
function namespacesRead(file: string): string[] {
  const text = read(file);
  const found: string[] = [];
  for (const m of text.matchAll(/useTranslations\(\s*['"`]([A-Za-z.]+)/g)) found.push(m[1]!);
  for (const m of text.matchAll(/namespace=["']([A-Za-z.]+)["']/g)) found.push(m[1]!);
  // A toggle used with no `namespace` prop reads its default.
  for (const m of text.matchAll(/<(PushToggle|InstallApp)\b([\s\S]*?)\/>/g)) {
    if (!/namespace=/.test(m[2]!)) {
      found.push(m[1] === 'PushToggle' ? 'Videochat.push' : 'Videochat.install');
    }
  }
  return found;
}

/** The namespaces read by the browser's components reachable from a scope's pages. */
function namespacesReadBy(scope: string): Set<string> {
  const files = allSourceFiles(LOCALE_DIR).filter((file) =>
    SCOPES[scope]!.roots(file.slice(LOCALE_DIR.length + 1)),
  );
  if (scope === 'base') files.push(join(SRC, 'app', 'not-found.tsx'));
  const reachable = closure(files);
  // A 'use client' file and everything it imports run in the browser.
  const clientRoots = [...reachable].filter((f) => /^\s*['"]use client['"]/.test(read(f)));
  const inBrowser = closure(clientRoots);
  const found = new Set<string>();
  for (const file of reachable) {
    for (const ns of namespacesRead(file)) {
      // `namespace="…"` props are passed by Server Components to the client toggles.
      if (inBrowser.has(file) || read(file).includes(`namespace="${ns}"`)) found.add(ns);
    }
  }
  return found;
}

function covers(handed: readonly string[], read: string): boolean {
  return handed.some((h) => read === h || read.startsWith(`${h}.`));
}

describe('client messages of each host', () => {
  const usedBy = Object.fromEntries(
    Object.keys(SCOPES).map((name) => [name, namespacesReadBy(name)]),
  );

  for (const [name, scope] of Object.entries(SCOPES)) {
    const handed = [...BASE_CLIENT_NAMESPACES, ...scope.handed];

    it(`${name}: hands every namespace its browser components read`, () => {
      expect([...usedBy[name]!].filter((ns) => !covers(handed, ns)).sort()).toEqual([]);
    });

    it(`${name}: hands nothing its browser components do not read`, () => {
      // A handed path is needed when a component reads it, or reads the namespace around it.
      const idle = scope.handed.filter(
        (h) => ![...usedBy[name]!].some((ns) => ns === h || h.startsWith(`${ns}.`)),
      );
      expect(idle).toEqual([]);
    });
  }

  it('the base hands nothing that no scope reads', () => {
    const all = Object.values(usedBy).flatMap((set) => [...set]);
    const idle = BASE_CLIENT_NAMESPACES.filter(
      (h) => !all.some((ns) => ns === h || h.startsWith(`${ns}.`)),
    );
    expect(idle).toEqual([]);
  });

  it('sees a component that has no "use client" but runs in the browser (the map search)', () => {
    expect(usedBy.cruising).toContain('Cruising.search');
  });
});

describe('client messages of the three apps on the app host', () => {
  // There the frame is the app host's: no `AppHeader`, whose switcher needs the rest of the base.
  const HEADER = join(SRC, 'components', 'layout', 'AppHeader.tsx');

  it.each(['cruising', 'swipe', 'videochat'] as const)(
    '%s: the smaller base covers what its pages read',
    (app) => {
      const seen = new Set<string>();
      const queue = allSourceFiles(join(LOCALE_DIR, app));
      while (queue.length > 0) {
        const file = queue.pop()!;
        if (seen.has(file) || file === SHELL_FRAME || file === HEADER) continue;
        seen.add(file);
        queue.push(...imports(file));
      }
      const inBrowser = closure([...seen].filter((f) => /^\s*['"]use client['"]/.test(read(f))));
      const own = app === 'swipe' ? APP_NAMESPACES.swipeCompose : [];
      const handed = [...SHELL_BASE_NAMESPACES, ...APP_NAMESPACES[app], ...own];
      const missing = [...inBrowser].flatMap((file) =>
        namespacesRead(file)
          .filter((ns) => !covers(handed, ns))
          .map((ns) => `${ns} in ${file.slice(SRC.length)}`),
      );
      expect(missing).toEqual([]);
      // And the layout hands that base.
      expect(read(join(LOCALE_DIR, app, 'layout.tsx'))).toContain('base={SHELL_BASE_NAMESPACES}');
    },
  );
});

describe('client messages of the app host’s frame', () => {
  const reachable = closure([SHELL_FRAME]);
  const inBrowser = closure([...reachable].filter((f) => /^\s*['"]use client['"]/.test(read(f))));
  const handed = [...SHELL_BASE_NAMESPACES, ...SHELL_NAMESPACES];

  /** Every message the browser's part of the frame reads, down to its first key. */
  function keysRead(): string[] {
    return [...inBrowser].flatMap((file) => {
      const text = read(file);
      const namespace = /useTranslations\(\s*'([A-Za-z.]+)'/.exec(text)?.[1];
      if (!namespace) return [];
      return [...text.matchAll(/\bt\(\s*['"`]([A-Za-z]+)/g)].map((m) => `${namespace}.${m[1]}`);
    });
  }

  it('hands every message its browser components read, and no namespace nothing reads', () => {
    const keys = keysRead();
    expect(keys).toContain('Shell.entries');
    expect(keys).toContain('Notifications.bellUnread');
    expect(keys.filter((key) => !covers(handed, key))).toEqual([]);
    expect(SHELL_NAMESPACES.filter((h) => !keys.some((k) => covers([h], k)))).toEqual([]);
  });

  it('the layout of Chats hands the ring its own words and not the base of the site, which names the apps', () => {
    const layout = read(join(LOCALE_DIR, '(shell)', 'layout.tsx'));
    expect(layout.match(/<ClientMessages[^>]*>/g)).toEqual([
      "<ClientMessages base={['Calls.ring']}>",
    ]);
    const words = JSON.stringify(pickMessages(en, ['Calls.ring']));
    expect(words).toContain('is calling');
    expect(words).not.toMatch(/cruising|swipe|videochat/i);
  });

  it('names no app: these messages are in the HTML of Chats', () => {
    const messages = JSON.stringify(pickMessages(en, handed));
    expect(messages).toContain('Discover');
    expect(messages).not.toMatch(/cruising|swipe|videochat/i);
  });
});
