import 'server-only';
import type { Metadata } from 'next';
import { HTML_LANG, OG_LOCALES, routing, type AppLocale } from '@/i18n/routing';
import { BRAND } from '@/lib/brand';
import { env } from '@/lib/env';

/** An image for `og:image`: a URL, or a URL with its size and alt text. */
export type OgImage = string | { url: string; width: number; height: number; alt: string };

/**
 * The image to share a page with: its cover when it has one, otherwise the preview generated at
 * `generatedPath` (a route rendering the title with `renderOgImage`).
 */
export function shareImage(
  coverImageUrl: string | null,
  generatedPath: string,
  alt: string,
): OgImage {
  return coverImageUrl ?? { url: generatedPath, width: 1200, height: 630, alt };
}

/** Absolute URL on this site, e.g. absoluteUrl('/en/legal') → https://neoqlick.com/en/legal */
export function absoluteUrl(path: string): string {
  return `${env.SITE_URL}${path.startsWith('/') ? path : `/${path}`}`;
}

/**
 * Canonical + hreflang alternates for a locale-less path (`''` for home, `/legal`).
 * Relative URLs resolve against `metadataBase` (set in the [locale] layout).
 */
export function localeAlternates(
  locale: string,
  path = '',
  locales: readonly string[] = routing.locales,
): NonNullable<Metadata['alternates']> {
  const languages: Record<string, string> = {};
  for (const l of locales) languages[HTML_LANG[l as AppLocale] ?? l] = `/${l}${path}`;
  languages['x-default'] = `/${routing.defaultLocale}${path}`;
  return { canonical: `/${locale}${path}`, languages };
}

/**
 * Metadata for a page: title, description, alternates and Open Graph basics (the portal and the
 * account pages list all seven languages).
 */
export function pageMetadata({
  locale,
  path = '',
  title,
  description,
  noindex = false,
  images,
}: {
  locale: string;
  path?: string;
  title?: string;
  description?: string;
  noindex?: boolean;
  images?: OgImage[];
}): Metadata {
  const shared = images && images.length > 0 ? images : [BRAND.ogImage];
  const known = locale as AppLocale;
  return {
    title,
    description,
    alternates: localeAlternates(locale, path),
    // Page-level openGraph and twitter replace the layout's objects, so repeat the shared fields
    // here: the site name, the language and the others, the image and the page's own title.
    openGraph: {
      type: 'website',
      siteName: BRAND.name,
      title,
      description,
      url: `/${locale}${path}`,
      locale: OG_LOCALES[known] ?? OG_LOCALES.en,
      alternateLocale: routing.locales.filter((l) => l !== locale).map((l) => OG_LOCALES[l]),
      images: shared,
    },
    twitter: { card: 'summary_large_image', title, description, images: shared },
    ...(noindex ? { robots: { index: false, follow: false } } : {}),
  };
}
