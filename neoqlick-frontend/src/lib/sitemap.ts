import { HTML_LANG, routing } from '@/i18n/routing';
import { listCruisingSitemap } from '@/lib/api/cruising';
import { getHealthCenterPlaces } from '@/lib/api/cruising-safety';
import { healthCityPaths } from '@/lib/health-city';
import { cruisingSitemapPaths } from '@/lib/cruising-indexing';
import { env, legalOwner } from '@/lib/env';
import { isShellHost } from '@/lib/hosts';
import { appLocales } from '@/lib/locales';
import { chunk, latestDate, SITEMAP_FILE_URLS, type SitemapEntry } from '@/lib/sitemap-xml';
import { webappForHost } from '@/lib/webapps';
import { WEBAPP_PUBLIC_PATHS, webappOrigin, webappUrl } from '@/lib/webapp-seo';

/** One file of a host's sitemap: the name it is served under and the pages in it. */
/** `lastModified` is the latest date of its pages; `entries` is empty when the file was not asked for. */
export type SitemapFile = { name: string; lastModified?: string; entries: SitemapEntry[] };

/** Which files' entries are built: all (the default), none (an index only needs the names) or one. */
export type SitemapBuild = 'all' | 'none' | { file: string };

/** What a host's sitemap is: one file served as `/sitemap.xml`, or files under an index. */
export type HostSitemap = { index: boolean; origin: string | null; files: SitemapFile[] };

/** Where the files of an index are served, on the host that asked. */
export const SITEMAP_FILES_PATH = '/sitemap-files';

/** Cruising's pages worth ranking (see `cruising-indexing`), with their real last change. */
async function cruisingPaths(): Promise<{ path: string; lastModified?: string }[]> {
  try {
    return cruisingSitemapPaths(await listCruisingSitemap());
  } catch {
    return [];
  }
}

/** The health city pages worth ranking; none when the list of cities can't be read. */
async function healthPaths(): Promise<{ path: string }[]> {
  try {
    return healthCityPaths(await getHealthCenterPlaces());
  } catch {
    return [];
  }
}

function appEntries(
  app: NonNullable<ReturnType<typeof webappForHost>>,
  paths: readonly { path: string; lastModified?: string }[],
): SitemapEntry[] {
  // Each app's host lists the languages it speaks (all seven).
  const locales = appLocales(app);
  return paths.flatMap(({ path, lastModified }) =>
    locales.map((locale) => ({
      url: webappUrl(app, locale, path),
      lastModified,
      changeFrequency: 'weekly' as const,
      priority: path === '' ? 1 : 0.5,
      alternates: {
        languages: {
          ...Object.fromEntries(locales.map((l) => [HTML_LANG[l], webappUrl(app, l, path)])),
          'x-default': webappUrl(app, routing.defaultLocale, path),
        },
      },
    })),
  );
}

/**
 * The sitemap of the host asking. The portal and the Swipe and Videochat hosts are one file. Cruising's
 * is an index over files cut by type and by run of pages (its static pages and places, then its
 * spots), each of at most `floor(10,000 / languages)` spots, so it never nears the limit of
 * 50,000 URLs however many spots there are. The app host has no files: it is not for search.
 */
export async function hostSitemap(
  host: string | null,
  build: SitemapBuild = 'all',
): Promise<HostSitemap> {
  if (isShellHost(host)) return { index: false, origin: null, files: [] };
  const app = webappForHost(host);
  const appPaths = app ? WEBAPP_PUBLIC_PATHS[app] : undefined;
  if (app && appPaths) {
    if (app !== 'cruising') {
      return {
        index: false,
        origin: null,
        files: [
          {
            name: 'sitemap',
            entries: appEntries(
              app,
              appPaths.map((path) => ({ path })),
            ),
          },
        ],
      };
    }
    const [dynamic, health] = await Promise.all([cruisingPaths(), healthPaths()]);
    const spots = dynamic.filter(({ path }) => path.startsWith('/spots/'));
    const pages = [
      ...appPaths.map((path) => ({ path })),
      ...health,
      ...dynamic.filter(({ path }) => !path.startsWith('/spots/')),
    ];
    // One file holds this many pages, each in every language of the host.
    const perFile = Math.max(1, Math.floor(SITEMAP_FILE_URLS / appLocales(app).length));
    // The pages are cut first and only the files asked for get their entries (each page is one
    // entry per language, so building all of them for one file would be the whole site's work).
    const named = (prefix: string, runs: { path: string; lastModified?: string }[][]) =>
      runs.map((run, index): SitemapFile => {
        const name = `${prefix}-${index + 1}`;
        const wanted = build === 'all' || (build !== 'none' && build.file === name);
        return {
          name,
          lastModified: latestDate(run.map((page) => page.lastModified)),
          entries: wanted ? appEntries(app, run) : [],
        };
      });
    return {
      index: true,
      origin: webappOrigin(app),
      files: [...named('pages', chunk(pages, perFile)), ...named('spots', chunk(spots, perFile))],
    };
  }
  // The portal: its home and legal pages in seven languages.
  const paths = legalOwner ? ['', '/legal', '/privacy', '/terms'] : [''];
  const url = (locale: string, path: string) => `${env.SITE_URL}/${locale}${path}`;
  return {
    index: false,
    origin: null,
    files: [
      {
        name: 'sitemap',
        entries: paths.flatMap((path) =>
          routing.locales.map((locale) => ({
            url: url(locale, path),
            priority: path === '' ? 1 : 0.4,
            alternates: {
              languages: {
                ...Object.fromEntries(routing.locales.map((l) => [HTML_LANG[l], url(l, path)])),
                'x-default': url(routing.defaultLocale, path),
              },
            },
          })),
        ),
      },
    ],
  };
}

/** Every page the host's sitemap lists, whatever file it is in. */
export async function hostSitemapEntries(host: string | null): Promise<SitemapEntry[]> {
  return (await hostSitemap(host)).files.flatMap((file) => file.entries);
}

/** The files of an index as its entries: where each is served and the latest date in it. */
export function indexEntries(sitemap: HostSitemap): { url: string; lastModified?: string }[] {
  return sitemap.files.map((file) => ({
    url: `${sitemap.origin}${SITEMAP_FILES_PATH}/${file.name}.xml`,
    lastModified: file.lastModified ?? latestDate(file.entries.map((entry) => entry.lastModified)),
  }));
}
