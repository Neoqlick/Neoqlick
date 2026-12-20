import { headers } from 'next/headers';
import { hostSitemap } from '@/lib/sitemap';
import { sitemapFileName, urlsetXml } from '@/lib/sitemap-xml';

/**
 * One file of an index (`/sitemap-files/spots-2.xml`). The address is checked before anything is
 * asked of the API, and only the requested file's pages are built; a name the host's index doesn't
 * list is 404.
 */
export const dynamic = 'force-dynamic';

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ file: string }> },
): Promise<Response> {
  const name = sitemapFileName((await params).file);
  if (!name) return new Response(null, { status: 404 });
  const sitemap = await hostSitemap((await headers()).get('host'), { file: name });
  const file = sitemap.index ? sitemap.files.find((each) => each.name === name) : undefined;
  if (!file) return new Response(null, { status: 404 });
  return new Response(urlsetXml(file.entries), {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=0, must-revalidate',
    },
  });
}
