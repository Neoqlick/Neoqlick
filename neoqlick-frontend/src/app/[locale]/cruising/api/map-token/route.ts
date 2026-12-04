import { NextResponse } from 'next/server';
import { requestMapToken } from '@/lib/api/cruising-map';
import { formatBbox, parseBbox } from '@/lib/cruising';
import { sameOrigin } from '@/lib/cruising-media';

export const dynamic = 'force-dynamic';

const PRIVATE = { 'Cache-Control': 'private, no-store' };

/**
 * A fresh map token for a map that stays open past the old one's 30 minutes (a BFF: the browser
 * never calls the API). The body may carry the box of a city's or the health map (`bbox`); the API
 * limits the token to it. Only this site may ask.
 */
export async function POST(request: Request) {
  const host =
    request.headers.get('x-forwarded-host')?.split(',')[0]?.trim() || request.headers.get('host');
  if (!sameOrigin(request.headers.get('origin'), host)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403, headers: PRIVATE });
  }
  let bbox: string | null = null;
  try {
    const body: unknown = await request.json();
    const asked =
      body && typeof body === 'object' && 'bbox' in body && typeof body.bbox === 'string'
        ? body.bbox
        : null;
    if (asked !== null) {
      const box = parseBbox(asked);
      if (!box)
        return NextResponse.json({ error: 'invalid bbox' }, { status: 400, headers: PRIVATE });
      bbox = formatBbox(box);
    }
  } catch {
    // No body: the free map's token.
  }
  const issued = await requestMapToken(bbox);
  if (!issued)
    return NextResponse.json({ error: 'unavailable' }, { status: 502, headers: PRIVATE });
  return NextResponse.json(
    { token: issued.token, expiresAt: issued.expiresAt, satellite: issued.satellite },
    { headers: PRIVATE },
  );
}
