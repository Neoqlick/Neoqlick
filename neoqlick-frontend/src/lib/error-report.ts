/**
 * Which errors are worth a row in Admin → Errors. Pure functions shared by
 * the server hook (instrumentation.ts) and the browser reporter; no `server-only`.
 */

/** Browser noise nobody can fix: extensions, cross-origin scripts (ads), benign browser quirks. */
const BROWSER_NOISE = [
  /^Script error\.?$/i,
  /ResizeObserver loop/i,
  /chrome-extension:\/\//,
  /moz-extension:\/\//,
  /safari-(web-)?extension:\/\//,
  /Non-Error promise rejection captured/i,
  // A new release while the tab was open: the next navigation loads it.
  /Loading chunk [\w-]+ failed/i,
  /ChunkLoadError/,
  // The visitor's connection, not the code.
  /^(TypeError: )?(Failed to fetch|NetworkError when attempting to fetch resource\.|Load failed)$/i,
  /AbortError/,
];

export function isBrowserNoise(message: string, stack?: string): boolean {
  return BROWSER_NOISE.some(
    (pattern) => pattern.test(message.trim()) || (stack ? pattern.test(stack) : false),
  );
}

/**
 * Server errors Next.js reports that are not bugs: an API answer the page didn't handle that the
 * visitor caused (4xx), or the API being down (503, which the server monitor already alerts on).
 */
export function isExpectedServerError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { name, status } = error as { name?: unknown; status?: unknown };
  return name === 'ApiError' && typeof status === 'number' && (status < 500 || status === 503);
}

/**
 * The path without query string or fragment, and with Flash viewer ids and single-use file tokens
 * redacted so no Flash opening ever appears in error logs.
 */
export function pathOnly(path: string): string {
  const clean = path.replace(/[?#].*$/, '');
  return (
    clean
      .replace(/(\/(?:swipe\/)?)flash-file\/(?:own\/)?[^/]+/i, '$1flash-file/[token]')
      .replace(/(\/(?:swipe\/)?)flash\/[^/]+/i, '$1flash/[id]')
      // A Destacado's ids and the archive's: whose Flash was looked at is not for the logs either.
      .replace(/(\/(?:swipe\/)?)highlight-file\/[^/]+(?:\/[^/]+)?/i, '$1highlight-file/[id]')
      .replace(/(\/(?:swipe\/)?)highlight-cover\/[^/]+/i, '$1highlight-cover/[id]')
      .replace(/(\/(?:swipe\/)?)highlight\/[^/]+/i, '$1highlight/[id]')
      .replace(/(\/(?:swipe\/)?)archive-file\/[^/]+/i, '$1archive-file/[id]')
      .replace(/(\/(?:swipe\/)?)archive\/[^/]+/i, '$1archive/[id]')
      // A place's page and its map tiles: the place opened, and the Flash it came from, are not
      // for the logs either (the tile's `t` is a query and is cut above).
      .replace(/(\/(?:swipe\/)?)place-tile\/.+$/i, '$1place-tile/[tile]')
      .replace(/(\/(?:swipe\/)?)place\/[^/]+/i, '$1place/[key]')
      // A recording of a Live: whose it is, is not for the logs either.
      .replace(/(\/(?:swipe\/)?)recordings?\/[^/]+/i, '$1recording/[id]')
  );
}
