import { BadGatewayException, HttpException, Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service.js';
import { UpstreamPacer } from '../cruising/map-tiles.rules.js';
import {
  NEARBY_LIMIT,
  NEARBY_RADIUS_KM,
  PLACE_OSM_KEYS,
  SEARCH_BIAS_DECIMALS,
  SEARCH_LIMIT,
  atDecimals,
  placesFrom,
  type PlaceCandidate,
} from './swipe-places.rules.js';

/** What the product says about itself to the services it calls: its contact address, nothing personal. */
export const PLACES_USER_AGENT = 'Neoqlick/1.0 (+https://neoqlick.com; hello@neoqlick.com)';
/** One request a second to the search service for the whole server. */
export const PLACES_PER_SECOND = 1;
/** A request waits at most this long for its turn, then is told to try again. */
export const PLACES_MAX_WAIT_MS = 3_000;
export const PLACES_TIMEOUT_MS = 5_000;
/** An answer is a list of at most 30 places: far below this. */
export const PLACES_MAX_BYTES = 512 * 1024;
/** After a 429 from the search service, nothing is sent for at least this long. */
export const PLACES_MIN_PAUSE_MS = 60_000;

/** The queue is full or the search service asked us to wait: try again (429, `PLACES_BUSY`). */
export class PlacesBusyException extends HttpException {
  constructor() {
    super({ message: 'Places are busy: try again in a moment', code: 'PLACES_BUSY' }, 429);
  }
}

/** The search service did not give a list (502, `PLACES_UNAVAILABLE`); the message says nothing else. */
export class PlacesUnavailableException extends BadGatewayException {
  constructor() {
    super({ message: 'Places are not available now', code: 'PLACES_UNAVAILABLE' });
  }
}

/** The clock and the wait of the queue, replaceable so a test needs no real second. */
export interface PlacesClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

const realClock: PlacesClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** The seconds a `Retry-After` header asks for (a number or a date), else 0. */
function retryAfterMs(header: string | null, now: number): number {
  if (header === null) return 0;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - now) : 0;
}

/**
 * The only caller of the place search service (Photon): one request a second for the whole server, a
 * queue that says "busy" instead of waiting long, a pause when the service says stop, no redirect, a
 * short timeout, a capped answer. What leaves is the `User-Agent` and the parameters the server chose;
 * nothing about the member. A failure logs its status or error class and nothing else: the URL carries
 * the coordinates and the query, and so does the message of a failed `fetch`.
 */
@Injectable()
export class PlacesUpstream {
  private readonly logger = new Logger(PlacesUpstream.name);
  /** Replaced by tests. */
  clock: PlacesClock = realClock;
  pacer = new UpstreamPacer(PLACES_PER_SECOND, PLACES_MAX_WAIT_MS);
  timeoutMs = PLACES_TIMEOUT_MS;
  private pausedUntil = 0;

  constructor(private readonly config: AppConfigService) {}

  /** The named places around a position, nearest first (the search service's `/reverse`). */
  nearby(lat: number, lon: number): Promise<PlaceCandidate[]> {
    const params = new URLSearchParams({
      lat: String(lat),
      lon: String(lon),
      radius: String(NEARBY_RADIUS_KM),
      limit: String(NEARBY_LIMIT),
    });
    return this.get('/reverse', params);
  }

  /** The places a text finds, with the position only as a bias at two decimals. */
  search(q: string, near?: { lat: number; lon: number }): Promise<PlaceCandidate[]> {
    const params = new URLSearchParams({ q, limit: String(SEARCH_LIMIT) });
    if (near) {
      params.set('lat', atDecimals(near.lat, SEARCH_BIAS_DECIMALS));
      params.set('lon', atDecimals(near.lon, SEARCH_BIAS_DECIMALS));
    }
    return this.get('/api', params);
  }

  private async get(path: string, params: URLSearchParams): Promise<PlaceCandidate[]> {
    for (const key of PLACE_OSM_KEYS) params.append('osm_tag', key);
    const url = `${this.config.placesSearchUrl}${path}?${params.toString()}`;
    if (this.pausedUntil > this.clock.now()) throw new PlacesBusyException();
    const wait = this.pacer.reserve(this.clock.now());
    if (wait === null) throw new PlacesBusyException();
    if (wait > 0) await this.clock.sleep(wait);
    // The pause may have begun while this request waited for its turn: none goes out during it.
    if (this.pausedUntil > this.clock.now()) throw new PlacesBusyException();
    return placesFrom(await this.fetchJson(url));
  }

  private async fetchJson(url: string): Promise<unknown> {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: 'error',
        headers: { 'User-Agent': PLACES_USER_AGENT, Accept: 'application/json' },
      });
      if (response.status === 429) {
        const asked = retryAfterMs(response.headers.get('retry-after'), this.clock.now());
        this.pausedUntil = this.clock.now() + Math.max(PLACES_MIN_PAUSE_MS, asked);
        this.logger.warn('The place search service asked us to wait: status=429');
        throw new PlacesBusyException();
      }
      if (!response.ok) {
        this.logger.warn(`The place search failed: status=${response.status}`);
        throw new PlacesUnavailableException();
      }
      const length = Number(response.headers.get('content-length') ?? 0);
      if (length > PLACES_MAX_BYTES) throw new PlacesUnavailableException();
      return JSON.parse(await this.readCapped(response)) as unknown;
    } catch (error) {
      if (error instanceof PlacesBusyException || error instanceof PlacesUnavailableException) {
        throw error;
      }
      // Never the message: a failed fetch carries the URL, with the query and the position.
      this.logger.warn(
        `The place search failed: class=${error instanceof Error ? error.name : 'unknown'}`,
      );
      throw new PlacesUnavailableException();
    }
  }

  private async readCapped(response: Response): Promise<string> {
    if (!response.body) throw new PlacesUnavailableException();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > PLACES_MAX_BYTES) throw new PlacesUnavailableException();
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
  }
}
