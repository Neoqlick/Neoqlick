/**
 * The ODbL file of the imported venues, as the website passes it on: the API's body, status,
 * `Content-Type` and `Cache-Control` unchanged, and `X-Robots-Tag: noindex` (a data file is not a
 * page to rank). Pure, so a test can read it.
 */

/** What an answer of the API is turned into for the visitor. */
export function osmDataResponse(upstream: Response): Response {
  if (upstream.status === 429) {
    const headers = new Headers({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
    const wait = upstream.headers.get('retry-after');
    if (wait) headers.set('Retry-After', wait);
    return new Response(null, { status: 429, headers });
  }
  if (!upstream.ok || !upstream.body) {
    void upstream.body?.cancel().catch(() => undefined);
    return new Response(null, {
      status: 502,
      headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' },
    });
  }
  const headers = new Headers({ 'X-Robots-Tag': 'noindex' });
  for (const name of ['content-type', 'cache-control']) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(upstream.body, { status: upstream.status, headers });
}
