import 'server-only';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { HTML_LANG, OG_LOCALES, routing, type AppLocale } from '@/i18n/routing';
import { appLocales, localeFor } from '@/lib/locales';
import { env } from '@/lib/env';
import { hasAdultLabel } from '@/lib/adult-label';
import { VIDEOCHAT_PAGE_PATHS } from '@/lib/videochat-pages';
import { webappHost, type Webapp } from '@/lib/webapps';

/** The web app's own origin next to SITE_URL (https://neoqlick.com → https://cruising.neoqlick.com). */
export function webappOrigin(app: Webapp): string {
  const site = new URL(env.SITE_URL);
  return `${site.protocol}//${webappHost(app, site.host)}`;
}

/**
 * A page of the web app as people (and search engines) reach it on its host, without the origin:
 * `webappPath('videochat', 'es', '/rules')` → `/es/rules` (the proxy rewrites it to the app's route).
 */
export function webappPath(_app: Webapp, locale: string, path = ''): string {
  return `/${locale}${path}`;
}

/** Absolute URL of a page of the web app on its host. */
export function webappUrl(app: Webapp, locale: string, path = ''): string {
  return `${webappOrigin(app)}${webappPath(app, locale, path)}`;
}

/**
 * An app's home on its host in the page's language, for the switcher's links (no query, no
 * fragment): all three apps speak all seven languages.
 */
export function webappHomeUrl(app: Webapp, locale: string): string {
  return webappUrl(app, localeFor(app, locale));
}

/** Canonical + hreflang (x-default: the default locale) of a web app's page, absolute on its host. */
export function webappAlternates(
  app: Webapp,
  locale: string,
  path = '',
): NonNullable<Metadata['alternates']> {
  const languages: Record<string, string> = {};
  // Every app lists the languages its host speaks (`locales.ts`).
  for (const l of appLocales(app)) languages[HTML_LANG[l]] = webappUrl(app, l, path);
  languages['x-default'] = webappUrl(app, routing.defaultLocale, path);
  return { canonical: webappUrl(app, locale, path), languages };
}

/** The web app's public pages, the only ones its host lists in sitemap.xml (locale-less paths). */
export const WEBAPP_PUBLIC_PATHS: Partial<Record<Webapp, string[]>> = {
  videochat: ['', '/rules', ...VIDEOCHAT_PAGE_PATHS],
  swipe: ['', '/rules', '/takedown'],
  // Spots and place pages are added from the API's sitemap (app/sitemap.ts).
  cruising: [
    '',
    '/map',
    '/places',
    '/health',
    '/rules',
    '/takedown',
    '/terms-of-use',
    '/privacy-policy',
  ],
};

/**
 * The metadata of an inner page of a web app. Next.js replaces a parent's `openGraph` and
 * `twitter` as a whole, so every page repeats the shared fields here: the site name, the language and
 * the others, the share image and its own title and description, for Open Graph and for Twitter.
 * The site name is the app's own (`metaSuffix` of its messages). The `rating` label follows the
 * list in `lib/adult-label.ts` by the page's `path`: a page that is not explicit takes away the
 * label the app's layout sets (`other` is merged, an empty value renders no tag). `robots` is the
 * page's own (a filtered list, an account-only page).
 */
const APP_NAMESPACE = { cruising: 'Cruising', swipe: 'Swipe', videochat: 'Videochat' } as const;

export async function webappMetadata({
  app,
  locale,
  path = '',
  title,
  description,
  robots,
  memberContent = false,
}: {
  app: Webapp;
  locale: string;
  path?: string;
  title: string;
  description?: string;
  robots?: Metadata['robots'];
  /**
   * The viewer is shown members' own words or names on this page (a city page for a member who
   * has entered): the label stays whatever the list says. Crawlers are never members.
   */
  memberContent?: boolean;
}): Promise<Metadata> {
  const siteName = (
    await getTranslations({ locale: locale as AppLocale, namespace: APP_NAMESPACE[app] })
  )('metaSuffix');
  const image = { url: webappPath(app, locale, '/og'), width: 1200, height: 630, alt: title };
  const known = locale as AppLocale;
  return {
    title: { absolute: title },
    description,
    alternates: webappAlternates(app, locale, path),
    openGraph: {
      type: 'website',
      siteName,
      title,
      description,
      url: webappPath(app, locale, path),
      locale: OG_LOCALES[known] ?? OG_LOCALES.en,
      alternateLocale: appLocales(app)
        .filter((l) => l !== locale)
        .map((l) => OG_LOCALES[l]),
      images: [image],
    },
    twitter: { card: 'summary_large_image', title, description, images: [image] },
    ...(robots === undefined ? {} : { robots }),
    other: { rating: memberContent || hasAdultLabel(app, path) ? 'adult' : '' },
  };
}

/**
 * The metadata of a page whose entity does not exist (a city or a spot that is gone): a title and
 * nothing else that names an address. No canonical or alternates (the layout's would point to the
 * app's home), no share card, and no robots tag of its own: Next.js writes the one `noindex` of a
 * 404 itself, and a second one from the layout would contradict it.
 */
export function webappMissingMetadata(title: string): Metadata {
  return {
    title: { absolute: title },
    description: null,
    alternates: null,
    openGraph: null,
    twitter: null,
    robots: null,
    other: { rating: '' },
  };
}
