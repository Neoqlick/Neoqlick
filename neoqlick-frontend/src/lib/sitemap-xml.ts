/**
 * Sitemap files as XML: a `urlset` (a page, its language alternates and its date) and a
 * `sitemapindex` over files. Pure. A file may hold 50,000 URLs and 50 MB; the files are cut well
 * under that.
 */

/** Most URLs of one sitemap file (the protocol's own limit). */
export const SITEMAP_LIMIT = 50_000;
/**
 * What a file is cut at: far under the limit, so a language more or a spot more never breaks it and
 * a file is cheap to build and to read.
 */
export const SITEMAP_FILE_URLS = 10_000;

export type SitemapEntry = {
  url: string;
  lastModified?: string;
  changeFrequency?: 'weekly';
  priority?: number;
  alternates?: { languages: Record<string, string> };
};

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
};

function escapeXml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char);
}

const HEAD = '<?xml version="1.0" encoding="UTF-8"?>\n';

/** A sitemap file of pages, each with its language alternates (`xhtml:link`). */
export function urlsetXml(entries: readonly SitemapEntry[]): string {
  const body = entries.map((entry) => {
    const lines = [`<loc>${escapeXml(entry.url)}</loc>`];
    for (const [language, href] of Object.entries(entry.alternates?.languages ?? {})) {
      lines.push(
        `<xhtml:link rel="alternate" hreflang="${escapeXml(language)}" href="${escapeXml(href)}"/>`,
      );
    }
    if (entry.lastModified) lines.push(`<lastmod>${escapeXml(entry.lastModified)}</lastmod>`);
    if (entry.changeFrequency) lines.push(`<changefreq>${entry.changeFrequency}</changefreq>`);
    if (entry.priority !== undefined) lines.push(`<priority>${entry.priority}</priority>`);
    return `<url>${lines.join('')}</url>`;
  });
  return `${HEAD}<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">${body.join('')}</urlset>\n`;
}

/** A sitemap index: the files, each with the date of the latest page in it. */
export function sitemapIndexXml(files: readonly { url: string; lastModified?: string }[]): string {
  const body = files.map(
    (file) =>
      `<sitemap><loc>${escapeXml(file.url)}</loc>${
        file.lastModified ? `<lastmod>${escapeXml(file.lastModified)}</lastmod>` : ''
      }</sitemap>`,
  );
  return `${HEAD}<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${body.join('')}</sitemapindex>\n`;
}

/** `items` in runs of at most `size`. */
export function chunk<T>(items: readonly T[], size: number): T[][] {
  const runs: T[][] = [];
  for (let at = 0; at < items.length; at += size) runs.push(items.slice(at, at + size));
  return runs;
}

/** The latest of some `YYYY-MM-DD` dates (they sort as text), or undefined when there are none. */
export function latestDate(dates: readonly (string | undefined)[]): string | undefined {
  let latest: string | undefined;
  for (const date of dates) if (date && (!latest || date > latest)) latest = date;
  return latest;
}

/**
 * The file name an address of `/sitemap-files/` asks for (`spots-2.xml` gives `spots-2`), or null
 * when it is not one: only `pages-<n>.xml` and `spots-<n>.xml` with a plain number exist.
 */
export function sitemapFileName(segment: string): string | null {
  const match = /^((?:pages|spots)-[1-9]\d{0,5})\.xml$/.exec(segment);
  return match?.[1] ?? null;
}
