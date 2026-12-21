import { headers } from 'next/headers';
import { hostSitemap, indexEntries } from '@/lib/sitemap';
import { sitemapIndexXml, urlsetXml } from '@/lib/sitemap-xml';

/**
 * `/sitemap.xml` of the host asking. Generated per request: a build-time file has no API to read the
 * spots from. Cruising's is an index over files (`/sitemap-files/<name>.xml`); the other hosts' is
 * the one file, and the app host, which is not for search, has none (404).
 */
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  const sitemap = await hostSitemap((await headers()).get('host'), 'none');
  if (sitemap.files.length === 0) return new Response(null, { status: 404 });
  const body = sitemap.index
    ? sitemapIndexXml(indexEntries(sitemap))
    : urlsetXml(sitemap.files[0]?.entries ?? []);
  return new Response(body, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=0, must-revalidate',
    },
  });
}
