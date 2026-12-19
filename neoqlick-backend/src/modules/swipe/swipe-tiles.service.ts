import { BadGatewayException, HttpException, Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service.js';
import { EsriTileService, type SatelliteTile } from '../cruising/esri-tile.service.js';
import { keepSeconds } from '../cruising/map-tiles.rules.js';
import { PLACES_USER_AGENT } from './swipe-places.upstream.js';
import { isPng, PLACE_TILE_ZOOM, type TileLayer } from './swipe-places.rules.js';
import {
  diskCode,
  TILE_MIN_KEEP_MS,
  TileDiskCache,
  TurnQueue,
  TurnTimeout,
} from './swipe-tiles.cache.js';

/** One tile of the tile server a second at most, one at a time. */
export const OSM_TILE_GAP_MS = 500;
/** A request waits at most this long for its turn: a cold place's nine tiles all fill in time. */
export const OSM_TILE_MAX_WAIT_MS = 6_000;
export const OSM_TILE_TIMEOUT_MS = 3_000;
export const OSM_TILE_MAX_BYTES = 1024 * 1024;
/** Esri's timeout for this route, so a satellite tile stays under the website's own. */
export const SAT_TILE_TIMEOUT_MS = 3_000;

/** The tile server is busy: try again in a second (429). */
export class TileBusyException extends HttpException {
  constructor() {
    super({ message: 'Tiles are busy: try again in a moment', code: 'TILES_BUSY' }, 429);
  }
}

export interface PlaceTile {
  body: Buffer;
  contentType: string;
}

/**
 * The tiles of the place page. `osm` comes from a disk cache and, when it is missing, from the OSM
 * tile server (`TILES_URL`): one at a time, at most two a second, the same `User-Agent` as the
 * search, identical requests sharing one fetch; only a real PNG is cached or served. `sat` is the
 * same Esri tile as Cruising's satellite view, never cached. The tile servers see this server and
 * never a member; a failed upstream fetch or disk write logs its error class or code, never the URL
 * or the file path.
 */
@Injectable()
export class SwipeTilesService {
  private readonly logger = new Logger(SwipeTilesService.name);
  queue = new TurnQueue(OSM_TILE_GAP_MS, OSM_TILE_MAX_WAIT_MS);
  private cache: TileDiskCache | null = null;
  private readonly flights = new Map<string, Promise<PlaceTile>>();

  constructor(
    private readonly config: AppConfigService,
    private readonly esri: EsriTileService,
  ) {}

  /** For a test: the cache of its own folder and clock. */
  useCache(cache: TileDiskCache): void {
    this.cache = cache;
  }

  private disk(): TileDiskCache {
    this.cache ??= new TileDiskCache(this.config.swipeTilesDir);
    return this.cache;
  }

  /** Whether the satellite layer can be served now (a key, the secret, no cap reached). */
  satelliteAvailable(): Promise<boolean> {
    return this.esri.available();
  }

  /** Whether the satellite layer is set up at all (a key and the token secret). */
  get satelliteConfigured(): boolean {
    return this.esri.configured;
  }

  async tile(layer: TileLayer, x: number, y: number): Promise<PlaceTile> {
    if (layer === 'sat') return this.satellite(x, y);
    const key = `${x}/${y}`;
    const running = this.flights.get(key);
    if (running) return running;
    const flight = this.openStreetMap(x, y).finally(() => this.flights.delete(key));
    this.flights.set(key, flight);
    return flight;
  }

  private async satellite(x: number, y: number): Promise<PlaceTile> {
    const tile: SatelliteTile = await this.esri.tile(
      { z: PLACE_TILE_ZOOM, x, y },
      { timeoutMs: SAT_TILE_TIMEOUT_MS },
    );
    return { body: tile.body, contentType: tile.contentType };
  }

  private async openStreetMap(x: number, y: number): Promise<PlaceTile> {
    const png = 'image/png';
    const cached = await this.disk().read('osm', PLACE_TILE_ZOOM, x, y);
    if (cached) return { body: cached, contentType: png };
    try {
      const fetched = await this.queue.run(() => this.fetchOsm(x, y));
      try {
        await this.disk().write('osm', PLACE_TILE_ZOOM, x, y, fetched.body, fetched.keepMs);
      } catch (error) {
        // The tile is still served; the line says the disk's code and nothing about the tile.
        this.logger.warn(`The tile cache could not be written: code=${diskCode(error)}`);
      }
      return { body: fetched.body, contentType: png };
    } catch (error) {
      if (error instanceof TurnTimeout) throw new TileBusyException();
      if (error instanceof HttpException) throw error;
      throw new BadGatewayException('Tile unavailable');
    }
  }

  private async fetchOsm(x: number, y: number): Promise<{ body: Buffer; keepMs: number }> {
    try {
      const response = await fetch(`${this.config.tilesUrl}/${PLACE_TILE_ZOOM}/${x}/${y}.png`, {
        signal: AbortSignal.timeout(OSM_TILE_TIMEOUT_MS),
        redirect: 'error',
        headers: { 'User-Agent': PLACES_USER_AGENT, Accept: 'image/png' },
      });
      if (!response.ok) throw new Error(`status ${response.status}`);
      if (Number(response.headers.get('content-length') ?? 0) > OSM_TILE_MAX_BYTES) {
        throw new Error('too large');
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        size += chunk.length;
        if (size > OSM_TILE_MAX_BYTES) throw new Error('too large');
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks);
      if (!isPng(body)) throw new Error('not a png');
      const lifetime = keepSeconds(
        response.headers.get('cache-control'),
        response.headers.get('age'),
      );
      return { body, keepMs: Math.max(TILE_MIN_KEEP_MS, lifetime * 1000) };
    } catch (error) {
      // Never the message: it can carry the tile's URL.
      this.logger.warn(
        `A tile could not be fetched: class=${error instanceof Error ? error.name : 'unknown'}`,
      );
      throw new BadGatewayException('Tile unavailable');
    }
  }
}
