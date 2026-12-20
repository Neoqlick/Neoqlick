import { headers } from 'next/headers';
import { hostSitemap } from '@/lib/sitemap';
import { urlsetXml } from '@/lib/sitemap-xml';

/** One file of an index (`/sitemap-files/spots-2.xml`); a name the host's index doesn't list is 404. */
export const dynamic = 'force-dynamic';

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ file: string }> },
): Promise<Response> {
  const name = (await params).file.replace(/\.xml$/, '');
  const sitemap = await hostSitemap((await headers()).get('host'));
  const file = sitemap.index ? sitemap.files.find((each) => each.name === name) : undefined;
  if (!file || !(await params).file.endsWith('.xml')) return new Response(null, { status: 404 });
  return new Response(urlsetXml(file.entries), {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=0, must-revalidate',
    },
  });
}
