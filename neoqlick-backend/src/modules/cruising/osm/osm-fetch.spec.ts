import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OSM_MAX_EXTRACT_BYTES, OSM_USER_AGENT } from './osm.constants.js';
import { OsmRunError } from './osm-error.js';
import { HttpOsmDownloader, OsmHttp, type OsmHttpResponse } from './osm-fetch.js';

type Seen = { url: string; method: string; headers: Record<string, string> };

/** A scripted server: the answers by address, and what was asked. */
class FakeHttp extends OsmHttp {
  readonly seen: Seen[] = [];
  constructor(private readonly answers: Record<string, () => OsmHttpResponse | Error>) {
    super();
  }

  request(
    url: URL,
    init: { method: 'HEAD' | 'GET'; headers: Record<string, string> },
  ): Promise<OsmHttpResponse> {
    this.seen.push({ url: url.href, method: init.method, headers: init.headers });
    const answer = this.answers[`${init.method} ${url.href}`]?.();
    if (!answer) return Promise.reject(new Error(`unscripted ${init.method} ${url.href}`));
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  }
}

function reply(
  status: number,
  headers: Record<string, string> = {},
  body: string | null = null,
): OsmHttpResponse {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    status,
    header: (name) => lower[name.toLowerCase()] ?? null,
    body:
      body === null
        ? null
        : new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(body));
              controller.close();
            },
          }),
  };
}

const BASE = 'https://download.example';
const FILE = `${BASE}/europe/spain/spain-latest.osm.pbf`;
const ASKED = 'europe/spain-latest.osm.pbf';
const SINCE = new Date('2026-12-01T00:00:00Z');
const signal = () => new AbortController().signal;

async function failure(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof OsmRunError) return error.code;
    throw error;
  }
  return 'none';
}

describe('probing an extract', () => {
  it('follows the redirect of the latest address and sends the condition and the agent on every hop', async () => {
    const http = new FakeHttp({
      [`HEAD ${BASE}/${ASKED}`]: () =>
        reply(301, { Location: `/europe/spain/spain-latest.osm.pbf` }),
      [`HEAD ${FILE}`]: () =>
        reply(200, { 'Last-Modified': 'Tue, 15 Dec 2026 00:00:00 GMT', 'Content-Length': '1234' }),
    });
    const probe = await new HttpOsmDownloader(http, BASE).probe(ASKED, SINCE, signal());
    expect(probe).toMatchObject({ changed: true, contentLength: 1234, url: FILE });
    expect(probe.lastModified?.toISOString()).toBe('2026-12-15T00:00:00.000Z');
    expect(http.seen).toHaveLength(2);
    for (const request of http.seen) {
      expect(request.headers['User-Agent']).toBe(OSM_USER_AGENT);
      expect(request.headers['If-Modified-Since']).toBe(SINCE.toUTCString());
    }
  });

  it('answers unchanged on a 304', async () => {
    const http = new FakeHttp({ [`HEAD ${BASE}/${ASKED}`]: () => reply(304) });
    const probe = await new HttpOsmDownloader(http, BASE).probe(ASKED, SINCE, signal());
    expect(probe.changed).toBe(false);
  });

  it('compares the Last-Modified itself when a hop dropped the condition', async () => {
    const stale = new FakeHttp({
      [`HEAD ${BASE}/${ASKED}`]: () =>
        reply(200, { 'Last-Modified': 'Mon, 30 Nov 2026 00:00:00 GMT' }),
    });
    expect((await new HttpOsmDownloader(stale, BASE).probe(ASKED, SINCE, signal())).changed).toBe(
      false,
    );
    const same = new FakeHttp({
      [`HEAD ${BASE}/${ASKED}`]: () => reply(200, { 'Last-Modified': SINCE.toUTCString() }),
    });
    expect((await new HttpOsmDownloader(same, BASE).probe(ASKED, SINCE, signal())).changed).toBe(
      false,
    );
    const fresh = new FakeHttp({
      [`HEAD ${BASE}/${ASKED}`]: () =>
        reply(200, { 'Last-Modified': 'Tue, 01 Dec 2026 00:00:01 GMT' }),
    });
    expect((await new HttpOsmDownloader(fresh, BASE).probe(ASKED, SINCE, signal())).changed).toBe(
      true,
    );
  });

  it('sends no condition when there is no baseline, and takes the file as changed', async () => {
    const http = new FakeHttp({ [`HEAD ${BASE}/${ASKED}`]: () => reply(200, {}) });
    const probe = await new HttpOsmDownloader(http, BASE).probe(ASKED, null, signal());
    expect(probe.changed).toBe(true);
    expect(http.seen[0]!.headers['If-Modified-Since']).toBeUndefined();
  });

  it('refuses a redirect to a host outside the list, an http hop and a fourth hop', async () => {
    const elsewhere = new FakeHttp({
      [`HEAD ${BASE}/${ASKED}`]: () => reply(302, { Location: 'https://evil.example/x.osm.pbf' }),
    });
    expect(await failure(new HttpOsmDownloader(elsewhere, BASE).probe(ASKED, null, signal()))).toBe(
      'DOWNLOAD',
    );
    expect(elsewhere.seen).toHaveLength(1);

    const insecure = new FakeHttp({
      [`HEAD ${BASE}/${ASKED}`]: () => reply(302, { Location: `http://download.example/x` }),
    });
    expect(await failure(new HttpOsmDownloader(insecure, BASE).probe(ASKED, null, signal()))).toBe(
      'DOWNLOAD',
    );

    const loop = new FakeHttp({
      [`HEAD ${BASE}/${ASKED}`]: () => reply(302, { Location: '/a' }),
      [`HEAD ${BASE}/a`]: () => reply(302, { Location: '/b' }),
      [`HEAD ${BASE}/b`]: () => reply(302, { Location: '/c' }),
      [`HEAD ${BASE}/c`]: () => reply(302, { Location: '/d' }),
      [`HEAD ${BASE}/d`]: () => reply(200, {}),
    });
    expect(await failure(new HttpOsmDownloader(loop, BASE).probe(ASKED, null, signal()))).toBe(
      'DOWNLOAD',
    );
    // Three redirects are followed; the fourth is refused before it is asked.
    expect(loop.seen.map((request) => request.url)).toEqual([
      `${BASE}/${ASKED}`,
      `${BASE}/a`,
      `${BASE}/b`,
      `${BASE}/c`,
    ]);

    const threeHops = new FakeHttp({
      [`HEAD ${BASE}/${ASKED}`]: () => reply(302, { Location: '/a' }),
      [`HEAD ${BASE}/a`]: () => reply(302, { Location: '/b' }),
      [`HEAD ${BASE}/b`]: () => reply(302, { Location: '/c' }),
      [`HEAD ${BASE}/c`]: () => reply(200, {}),
    });
    expect((await new HttpOsmDownloader(threeHops, BASE).probe(ASKED, null, signal())).url).toBe(
      `${BASE}/c`,
    );
  });

  it('refuses an error status, a redirect with no location, a failed request and a huge file', async () => {
    const make = (answer: () => OsmHttpResponse | Error) =>
      new HttpOsmDownloader(new FakeHttp({ [`HEAD ${BASE}/${ASKED}`]: answer }), BASE);
    expect(await failure(make(() => reply(404)).probe(ASKED, null, signal()))).toBe('DOWNLOAD');
    expect(await failure(make(() => reply(500)).probe(ASKED, null, signal()))).toBe('DOWNLOAD');
    expect(await failure(make(() => reply(302)).probe(ASKED, null, signal()))).toBe('DOWNLOAD');
    expect(
      await failure(make(() => new Error('connection reset')).probe(ASKED, null, signal())),
    ).toBe('DOWNLOAD');
    const huge = reply(200, { 'Content-Length': String(OSM_MAX_EXTRACT_BYTES + 1) });
    expect(await failure(make(() => huge).probe(ASKED, null, signal()))).toBe('DOWNLOAD');
    const limit = reply(200, { 'Content-Length': String(OSM_MAX_EXTRACT_BYTES) });
    expect((await make(() => limit).probe(ASKED, null, signal())).contentLength).toBe(
      OSM_MAX_EXTRACT_BYTES,
    );
  });

  it('says TIMEOUT when the run was aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const http = new FakeHttp({ [`HEAD ${BASE}/${ASKED}`]: () => new Error('aborted') });
    expect(
      await failure(new HttpOsmDownloader(http, BASE).probe(ASKED, null, controller.signal)),
    ).toBe('TIMEOUT');
  });
});

describe('downloading an extract', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'neoqlick-osm-fetch-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const probe = { changed: true, lastModified: null, contentLength: null, url: FILE };

  it('writes the body to the file and counts its bytes', async () => {
    const http = new FakeHttp({ [`GET ${FILE}`]: () => reply(200, {}, 'extract-bytes') });
    const target = join(dir, 'extract.osm.pbf');
    const bytes = await new HttpOsmDownloader(http, BASE).download(probe, target, signal());
    expect(bytes).toBe(13);
    expect(readFileSync(target, 'utf8')).toBe('extract-bytes');
    // The body is fetched without the condition: the probe already decided.
    expect(http.seen[0]!.headers['If-Modified-Since']).toBeUndefined();
  });

  it('leaves no file when the server answers an error', async () => {
    const http = new FakeHttp({ [`GET ${FILE}`]: () => reply(503, {}, 'busy') });
    const target = join(dir, 'extract.osm.pbf');
    expect(await failure(new HttpOsmDownloader(http, BASE).download(probe, target, signal()))).toBe(
      'DOWNLOAD',
    );
    expect(existsSync(target)).toBe(false);
  });

  it('leaves no file when the body breaks half way', async () => {
    const broken: OsmHttpResponse = {
      status: 200,
      header: () => null,
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('half'));
          controller.error(new Error('reset'));
        },
      }),
    };
    const http = new FakeHttp({ [`GET ${FILE}`]: () => broken });
    const target = join(dir, 'extract.osm.pbf');
    expect(await failure(new HttpOsmDownloader(http, BASE).download(probe, target, signal()))).toBe(
      'DOWNLOAD',
    );
    expect(existsSync(target)).toBe(false);
  });

  it('refuses a redirect while downloading too', async () => {
    const http = new FakeHttp({
      [`GET ${FILE}`]: () => reply(302, { Location: 'https://evil.example/x' }),
    });
    expect(
      await failure(new HttpOsmDownloader(http, BASE).download(probe, join(dir, 'f'), signal())),
    ).toBe('DOWNLOAD');
  });
});
