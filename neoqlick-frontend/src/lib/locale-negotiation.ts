import type { AppLocale } from '@/i18n/routing';

/** One `Accept-Language` entry: a lower-case tag and its weight. */
type Preference = { tag: string; q: number };

/** The entries of an `Accept-Language` header, the most wanted first; a malformed one is skipped. */
function preferences(header: string): Preference[] {
  const entries: (Preference & { order: number })[] = [];
  header.split(',').forEach((part, order) => {
    const [range = '', ...params] = part.trim().split(';');
    const tag = range.trim().toLowerCase();
    if (!/^[a-z]{1,8}(-[a-z0-9]{1,8})*$/.test(tag)) return;
    const weight = params.map((p) => /^\s*q\s*=\s*([\d.]+)\s*$/i.exec(p)?.[1]).find(Boolean);
    const q = weight === undefined ? 1 : Number(weight);
    if (Number.isFinite(q) && q > 0) entries.push({ tag, q, order });
  });
  return entries.sort((a, b) => b.q - a.q || a.order - b.order);
}

/**
 * The language of a request with no language in its address, from its `Accept-Language`: the
 * first entry, by weight, that one of `locales` answers. Brazilian Portuguese is `pt-br` alone;
 * `pt`, `pt-PT` and every other Portuguese (`pt-AO`, `pt-MZ`) get European Portuguese, so a
 * visitor from Portugal is never sent to the Brazilian pages; any other tag is answered by its
 * language (`en-GB` → `en`, `es-MX` → `es`). Null when nothing matches (the default language).
 */
export function negotiateLocale(
  header: string | null | undefined,
  locales: readonly AppLocale[],
): AppLocale | null {
  if (!header) return null;
  const has = (locale: AppLocale) => locales.includes(locale);
  for (const { tag } of preferences(header)) {
    const language = tag.split('-')[0]!;
    if (language === 'pt') {
      const brazilian = tag === 'pt-br' || tag.startsWith('pt-br-');
      // Neither Portuguese stands in for the other on a host that lacks one: it is skipped.
      if (brazilian ? has('pt-br') : has('pt')) return brazilian ? 'pt-br' : 'pt';
      continue;
    }
    const exact = locales.find((locale) => locale === tag);
    if (exact) return exact;
    const byLanguage = locales.find((locale) => locale === language);
    if (byLanguage) return byLanguage;
  }
  return null;
}
