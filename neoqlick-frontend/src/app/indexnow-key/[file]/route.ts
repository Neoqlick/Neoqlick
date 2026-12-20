import { headers } from 'next/headers';
import { indexNowKeyFile } from '@/lib/indexnow-key';

/**
 * The IndexNow key file, `/<key>.txt` on Cruising's host (`next.config.ts` rewrites it here). The
 * key is read from `INDEXNOW_KEY`, so no file is committed; unset, or any other name, or another
 * host, is a plain 404.
 */
export const dynamic = 'force-dynamic';

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ file: string }> },
): Promise<Response> {
  const body = indexNowKeyFile((await params).file, (await headers()).get('host'));
  if (body === null) return new Response(null, { status: 404 });
  return new Response(body, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=0, must-revalidate',
    },
  });
}
