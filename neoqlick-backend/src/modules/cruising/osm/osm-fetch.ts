import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  OSM_MAX_EXTRACT_BYTES,
  OSM_MAX_REDIRECTS,
  OSM_MIRROR_HOSTS,
  OSM_USER_AGENT,
} from './osm.constants.js';
import { nextHop } from './osm.rules.js';
import { OsmRunError } from './osm-error.js';

export interface OsmHttpResponse {
  status: number;
  header(name: string): string | null;
  body: ReadableStream<Uint8Array> | null;
}

/** One HTTP request without redirects, so the policy decides every hop. Injectable for tests. */
export abstract class OsmHttp {
  abstract request(
    url: URL,
    init: { method: 'HEAD' | 'GET'; headers: Record<string, string>; signal: AbortSignal },
  ): Promise<OsmHttpResponse>;
}

export class FetchOsmHttp extends OsmHttp {
  async request(
    url: URL,
    init: { method: 'HEAD' | 'GET'; headers: Record<string, string>; signal: AbortSignal },
  ): Promise<OsmHttpResponse> {
    const response = await fetch(url, {
      method: init.method,
      headers: init.headers,
      redirect: 'manual',
      signal: init.signal,
    });
    return {
      status: response.status,
      header: (name) => response.headers.get(name),
      body: response.body,
    };
  }
}

export interface OsmProbe {
  /** The file is newer than the baseline (or there is no baseline). */
  changed: boolean;
  lastModified: Date | null;
  contentLength: number | null;
  /** The address after the redirects. */
  url: string;
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** Downloads extracts under the fetch rules; injectable for tests. */
export abstract class OsmDownloader {
  abstract probe(path: string, since: Date | null, signal: AbortSignal): Promise<OsmProbe>;
  abstract download(probe: OsmProbe, destination: string, signal: AbortSignal): Promise<number>;
}

export class HttpOsmDownloader extends OsmDownloader {
  constructor(
    private readonly http: OsmHttp,
    private readonly baseUrl: string,
  ) {
    super();
  }

  /**
   * Follows the redirects by hand (at most 3, only to the base host or the fixed mirrors, https
   * only) and returns the final response. `since` is sent on every hop.
   */
  private async follow(
    method: 'HEAD' | 'GET',
    start: URL,
    since: Date | null,
    signal: AbortSignal,
  ): Promise<{ response: OsmHttpResponse; url: URL }> {
    const baseHost = new URL(this.baseUrl).hostname;
    let url = start;
    for (let hops = 0; ; hops += 1) {
      const headers: Record<string, string> = { 'User-Agent': OSM_USER_AGENT };
      if (since) headers['If-Modified-Since'] = since.toUTCString();
      let response: OsmHttpResponse;
      try {
        response = await this.http.request(url, { method, headers, signal });
      } catch (error) {
        if (signal.aborted) throw new OsmRunError('TIMEOUT');
        throw new OsmRunError('DOWNLOAD', error instanceof Error ? error.name : 'request');
      }
      if (!REDIRECTS.has(response.status)) return { response, url };
      await response.body?.cancel().catch(() => undefined);
      const location = response.header('location');
      if (!location) throw new OsmRunError('DOWNLOAD', 'redirect without location');
      const hop = nextHop(url, location, hops, baseHost, OSM_MIRROR_HOSTS, OSM_MAX_REDIRECTS);
      if ('error' in hop) throw new OsmRunError('DOWNLOAD', `redirect ${hop.error}`);
      url = hop.url;
    }
  }

  async probe(path: string, since: Date | null, signal: AbortSignal): Promise<OsmProbe> {
    const start = new URL(path.replace(/^\/+/, ''), `${this.baseUrl.replace(/\/+$/, '')}/`);
    const { response, url } = await this.follow('HEAD', start, since, signal);
    if (response.status === 304) {
      return { changed: false, lastModified: since, contentLength: null, url: url.href };
    }
    if (response.status !== 200) throw new OsmRunError('DOWNLOAD', `status ${response.status}`);
    const stamp = response.header('last-modified');
    const lastModified = stamp && !Number.isNaN(Date.parse(stamp)) ? new Date(stamp) : null;
    const length = Number(response.header('content-length'));
    const contentLength = Number.isFinite(length) && length > 0 ? length : null;
    if (contentLength !== null && contentLength > OSM_MAX_EXTRACT_BYTES) {
      throw new OsmRunError('DOWNLOAD', 'extract too large');
    }
    // A hop that dropped the condition: the final file's date decides before the body is read.
    const changed = !(since && lastModified && lastModified.getTime() <= since.getTime());
    return { changed, lastModified, contentLength, url: url.href };
  }

  async download(probe: OsmProbe, destination: string, signal: AbortSignal): Promise<number> {
    const { response } = await this.follow('GET', new URL(probe.url), null, signal);
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel().catch(() => undefined);
      throw new OsmRunError('DOWNLOAD', `status ${response.status}`);
    }
    let bytes = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        bytes += chunk.length;
        if (bytes > OSM_MAX_EXTRACT_BYTES) done(new OsmRunError('DOWNLOAD', 'extract too large'));
        else done(null, chunk);
      },
    });
    try {
      await pipeline(
        Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>),
        counter,
        createWriteStream(destination, { mode: 0o600 }),
        { signal },
      );
    } catch (error) {
      await rm(destination, { force: true });
      if (error instanceof OsmRunError) throw error;
      if (signal.aborted) throw new OsmRunError('TIMEOUT');
      throw new OsmRunError('DOWNLOAD', 'body');
    }
    return bytes;
  }
}
