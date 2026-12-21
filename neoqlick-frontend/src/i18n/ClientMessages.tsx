import { NextIntlClientProvider } from 'next-intl';
import { getMessages } from 'next-intl/server';
import type { ReactNode } from 'react';
import { BASE_CLIENT_NAMESPACES } from './client-namespaces';
import type { AppLocale } from './routing';

export { APP_NAMESPACES } from './client-namespaces';

/** A catalogue: groups of messages; a message is a string or a list (a leaf either way). */
type Tree = { [key: string]: unknown };

const isTree = (value: unknown): value is Tree =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `from` added into `into`, the two merged where both have the same group; `from` is not changed. */
function merge(into: Tree, from: Tree): void {
  for (const [key, value] of Object.entries(from)) {
    const have = into[key];
    if (isTree(value) && isTree(have)) merge(have, value);
    else into[key] = structuredClone(value);
  }
}

/**
 * The parts of `all` named by `paths` (`Namespace` or `Namespace.part`), nested as they are in the
 * catalogue so that `useTranslations('Namespace.part')` finds them. A path that isn't there is left
 * out, and `all` is not changed.
 */
export function pickMessages(all: Tree, paths: readonly string[]): Tree {
  const picked: Tree = {};
  for (const path of paths) {
    const keys = path.split('.');
    let source: unknown = all;
    for (const key of keys) source = isTree(source) ? source[key] : undefined;
    if (source === undefined) continue;
    // Wrap the part in the groups above it: `A.b.c` becomes { A: { b: { c: part } } }.
    const wrapped: Tree = {};
    let cursor = wrapped;
    for (const key of keys.slice(0, -1)) cursor = (cursor[key] = {}) as Tree;
    cursor[keys[keys.length - 1]!] = source;
    merge(picked, wrapped);
  }
  return picked;
}

/**
 * Hands Client Components below it the base paths (`base`: the app host's frame has a smaller one)
 * plus `extra` (namespaces or `Namespace.part`).
 */
export async function ClientMessages({
  base = BASE_CLIENT_NAMESPACES,
  extra = [],
  locale,
  children,
}: {
  base?: readonly string[];
  extra?: readonly string[];
  /** Only where the request's locale isn't set (the root not-found page). */
  locale?: AppLocale;
  children: ReactNode;
}) {
  const all = await getMessages(locale ? { locale } : undefined);
  const messages = pickMessages(all as Tree, [...base, ...extra]);
  return (
    <NextIntlClientProvider locale={locale} messages={messages}>
      {children}
    </NextIntlClientProvider>
  );
}
