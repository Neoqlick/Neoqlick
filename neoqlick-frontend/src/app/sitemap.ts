import type { MetadataRoute } from 'next';
import { headers } from 'next/headers';
import { connection } from 'next/server';
import { routing } from '@/i18n/routing';
import { listCruisingSitemap } from '@/lib/api/cruising';
import { env, legalOwner } from '@/lib/env';
import { appLocales } from '@/lib/locales';
import { webappForHost } from '@/lib/webapps';
import { WEBAPP_PUBLIC_PATHS, webappUrl } from '@/lib/webapp-seo';

/** Cruising's spots, and the country and city pages that list them (short addresses on its host). */
async function cruisingPaths(): Promise<{ path: string; lastModified?: string }[]> {
  try {
    const items = await listCruisingSitemap();
    const places = new Map<string, string>();
    for (const item of items) {
      const country = `/places/${item.countryCode.toLowerCase()}`;
      places.set(country, item.updatedAt);
      places.set(`${country}/${item.citySlug}`, item.updatedAt);
    }
    return [
      ...items.map((item) => ({ path: `/spots/${item.slug}`, lastModified: item.updatedAt })),
      ...[...places].map(([path, lastModified]) => ({ path, lastModified })),
    ];
  } catch {
    return [];
  }
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  // Generated per request: a build-time sitemap has no API to read the spots from.
  await connection();
  const host = (await headers()).get('host');
  const app = webappForHost(host);
  const appPaths = app ? WEBAPP_PUBLIC_PATHS[app] : undefined;
  // A web app's host lists only its own public pages.
  if (app && appPaths) {
    const entries: { path: string; lastModified?: string }[] = [
      ...appPaths.map((path) => ({ path })),
      ...(app === 'cruising' ? await cruisingPaths() : []),
    ];
    // Cruising's host lists its six languages, the others English and Spanish.
    const locales = appLocales(app);
    return entries.flatMap(({ path, lastModified }) =>
      locales.map((locale) => ({
        url: webappUrl(app, locale, path),
        lastModified,
        changeFrequency: 'weekly' as const,
        priority: path === '' ? 1 : 0.5,
        alternates: {
          languages: Object.fromEntries(locales.map((l) => [l, webappUrl(app, l, path)])),
        },
      })),
    );
  }
  // The portal: its home and legal pages in six languages.
  const paths = legalOwner ? ['', '/legal', '/privacy', '/terms'] : [''];
  const url = (locale: string, path: string) => `${env.SITE_URL}/${locale}${path}`;
  return paths.flatMap((path) =>
    routing.locales.map((locale) => ({
      url: url(locale, path),
      priority: path === '' ? 1 : 0.4,
      alternates: {
        languages: Object.fromEntries(routing.locales.map((l) => [l, url(l, path)])),
      },
    })),
  );
}
