/**
 * Flash's member routes (and the location sticker's) carry ids and tokens in their path
 * (`/v1/swipe/flashes/<id>/view`, `/v1/swipe/flash-files/<token>`), and who opened what is the one
 * thing the feature keeps out of every log. What reaches a log line, an error group or a mail is
 * the reduced path, never the original.
 */
const FLASH_URL = /^\/v1\/swipe\/(flashes|flash-files|highlights|archive|places|tiles)(?=[/?#]|$)/i;

/** Whether the URL is one of Flash's member routes (any case: the router does not mind it). */
export function isFlashUrl(url: string | undefined): boolean {
  return FLASH_URL.test(url ?? '');
}

/** What the member routes may add after an id, and still be said in a log. */
const KNOWN_ACTIONS = new Set(['view', 'viewers', 'reaction', 'highlight', 'file']);

/**
 * The path with every id and token replaced and the query string dropped: `/v1/swipe/flashes`,
 * `/v1/swipe/flashes/mine`, `/v1/swipe/flashes/[redacted]/view`, `/v1/swipe/flash-files/[redacted]`.
 * A URL that is not Flash's comes back as it came.
 */
export function reduceFlashUrl(url: string): string {
  const match =
    /^\/v1\/swipe\/(flashes|flash-files|highlights|archive|places|tiles)(?=[/?#]|$)([^?#]*)/i.exec(
      url,
    );
  if (!match) return url;
  const segments = (match[2] ?? '').split('/').filter(Boolean);
  // The place routes carry a position in their body and a place's key and a tile in their path: the
  // two lookups are named, everything after `places/` and `tiles/` is one `[redacted]`.
  const place = match[1]?.toLowerCase();
  if (place === 'places' || place === 'tiles') {
    const [head] = segments;
    if (head === undefined) return `/v1/swipe/${place}`;
    if (
      place === 'places' &&
      segments.length === 1 &&
      ['nearby', 'search'].includes(head.toLowerCase())
    ) {
      return `/v1/swipe/places/${head.toLowerCase()}`;
    }
    return `/v1/swipe/${place}/[redacted]`;
  }
  // The archive and the Destacados: every id, whatever follows it, is one `[redacted]`.
  const family = match[1]?.toLowerCase();
  if (family === 'archive' || family === 'highlights') {
    const [first] = segments;
    if (first === undefined) return `/v1/swipe/${family}`;
    if (family === 'highlights' && segments.length === 1 && first.toLowerCase() === 'mine') {
      return '/v1/swipe/highlights/mine';
    }
    return `/v1/swipe/${family}/[redacted]`;
  }
  if (match[1]?.toLowerCase() === 'flash-files') {
    return segments.length > 0 ? '/v1/swipe/flash-files/[redacted]' : '/v1/swipe/flash-files';
  }
  const [first, second] = segments;
  if (first === undefined) return '/v1/swipe/flashes';
  if (segments.length === 1 && first.toLowerCase() === 'mine') return '/v1/swipe/flashes/mine';
  const action = second?.toLowerCase();
  const known = segments.length === 2 && action !== undefined && KNOWN_ACTIONS.has(action);
  return `/v1/swipe/flashes/[redacted]${known ? `/${action}` : ''}`;
}

const UUID_IN_TEXT = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/** A token of an opening (32 bytes in base64url: 43 characters) and a Flash's reference (`F` and 9). */
const TOKEN_IN_TEXT = /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g;
const REF_IN_TEXT = /(?<![A-Za-z0-9])F[A-Z0-9]{9}(?![A-Za-z0-9])/g;

/**
 * A message of an error on a Flash route with anything shaped like an id, a token or a Flash's
 * reference taken out: whatever put one there (a driver, a library), it never reaches a log or a
 * mail.
 */
export function scrubFlashText(text: string): string {
  return text
    .replace(UUID_IN_TEXT, '[redacted]')
    .replace(TOKEN_IN_TEXT, '[redacted]')
    .replace(REF_IN_TEXT, '[redacted]');
}
