import { BadGatewayException, HttpException, Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service.js';
import { EsriUsageRepository } from './esri-usage.repository.js';
import {
  keepSeconds,
  periodEnds,
  redactSecrets,
  UpstreamPacer,
  usagePeriods,
  type TileCoords,
} from './map-tiles.rules.js';

/** Esri World Imagery as an ArcGIS Location Platform API key with the basemap privilege reads it. */
const UPSTREAM =
  'https://ibasemaps-api.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile';
/** Tiles fetched from Esri a second, across every visitor. */
export const UPSTREAM_PER_SECOND = 20;
/** A request waits at most this long for its slot before it is told to retry. */
const MAX_WAIT_MS = 2_000;
const UPSTREAM_TIMEOUT_MS = 8_000;
/** A World Imagery tile is some tens of kB; anything bigger is not one. */
const MAX_TILE_BYTES = 1_000_000;
/** Longest a browser is told to keep a tile. */
const MAX_BROWSER_SECONDS = 86_400;

/** A daily or monthly cap is reached: satellite is paused for everyone (429, `X-Satellite: paused`). */
export class SatellitePausedException extends HttpException {
  constructor() {
    super('Satellite is paused', 429);
  }
}

/** Too many tiles are being fetched from Esri at this moment: try again in a second (429). */
export class SatelliteBusyException extends HttpException {
  constructor() {
    super('Satellite is busy', 429);
  }
}

/** What a caller that must not leave a trace of the tile it asked for changes. */
export interface TileOptions {
  /** Leave the tile's coordinates out of the line a failure logs (the place page's map). */
  quiet?: boolean;
  /** Give up on Esri after this long (default 8 s). */
  timeoutMs?: number;
}

export interface SatelliteTile {
  body: Buffer;
  contentType: string;
  /** Seconds the visitor's browser may keep it; 0 means not at all. */
  browserSeconds: number;
}

/**
 * Esri World Imagery tiles for the satellite view. The key stays
 * here: a tile is fetched with it server side and handed on, and the key is in no response, header,
 * log or error message. Nothing is written to disk and nothing is cached or shared: Esri's terms
 * let one request's output serve one user, so each tile served is its own request, and only the
 * visitor's browser keeps it (`browserSeconds`). Every tile fetched counts against the daily and monthly caps (kept
 * in the database so a deploy does not reset them), and fetches are spaced to 20 a second.
 *
 * Reusable: the place tiles' `sat` layer calls the same `tile`.
 */
@Injectable()
export class EsriTileService {
  private readonly logger = new Logger(EsriTileService.name);
  private readonly pacer = new UpstreamPacer(UPSTREAM_PER_SECOND, MAX_WAIT_MS);
  /** Until when a reached cap keeps satellite paused (the end of its UTC day or month). */
  private pausedUntil = 0;

  constructor(
    private readonly config: AppConfigService,
    private readonly usage: EsriUsageRepository,
  ) {}

  /** Whether satellite can be served at all: a key and the token secret are set. */
  get configured(): boolean {
    return this.config.esri !== null && this.config.placeTokenSecret !== undefined;
  }

  /** Whether satellite is on right now: configured and neither cap reached. */
  async available(): Promise<boolean> {
    const esri = this.config.esri;
    if (!esri || !this.configured) return false;
    const now = new Date();
    if (this.pausedUntil > now.getTime()) return false;
    const periods = usagePeriods(now);
    const used = await this.usage.usage(periods.day, periods.month);
    const ends = periodEnds(now);
    if (used.month >= esri.monthlyCap) this.pausedUntil = ends.month;
    else if (used.day >= esri.dailyCap) this.pausedUntil = ends.day;
    return this.pausedUntil <= now.getTime();
  }

  /**
   * One tile, fetched from Esri for this request alone. Throws `SatellitePausedException` over a cap,
   * `SatelliteBusyException` when Esri's 20 a second is taken, `BadGatewayException` when Esri
   * does not return a tile (its message never carries the URL or the key).
   */
  async tile(tile: TileCoords, options: TileOptions = {}): Promise<SatelliteTile> {
    const esri = this.config.esri;
    if (!esri) throw new BadGatewayException('Satellite is not available');
    if (this.pausedUntil > Date.now()) throw new SatellitePausedException();
    // No cache and no sharing of a fetch: each tile served is its own request to Esri.
    return this.fetchCounted(`${tile.z}/${tile.x}/${tile.y}`, tile, esri, options);
  }

  private async fetchCounted(
    key: string,
    tile: TileCoords,
    esri: { apiKey: string; dailyCap: number; monthlyCap: number },
    options: TileOptions,
  ): Promise<SatelliteTile> {
    const wait = this.pacer.reserve(Date.now());
    if (wait === null) throw new SatelliteBusyException();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));

    const periods = usagePeriods(new Date());
    const reserved = await this.usage.reserve(periods, {
      day: esri.dailyCap,
      month: esri.monthlyCap,
    });
    if (!reserved.ok) {
      const ends = periodEnds(new Date());
      this.pausedUntil = reserved.reached === 'month' ? ends.month : ends.day;
      this.logger.warn(`Satellite paused: the ${reserved.reached}'s tile cap is reached`);
      throw new SatellitePausedException();
    }

    try {
      return await this.fetchUpstream(tile, esri.apiKey, options.timeoutMs ?? UPSTREAM_TIMEOUT_MS);
    } catch (error) {
      // Esri returned no tile, so none is counted.
      await this.usage.release(periods).catch(() => undefined);
      this.logger.warn(
        options.quiet
          ? `Satellite tile failed: ${error instanceof Error ? error.name : 'unknown error'}`
          : `Satellite tile ${key} failed: ${redactSecrets(describe(error), esri.apiKey)}`,
      );
      throw new BadGatewayException('Satellite tile unavailable');
    }
  }

  private async fetchUpstream(
    { z, x, y }: TileCoords,
    apiKey: string,
    timeoutMs: number,
  ): Promise<SatelliteTile> {
    const response = await fetch(`${UPSTREAM}/${z}/${y}/${x}?token=${encodeURIComponent(apiKey)}`, {
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    });
    const contentType = response.headers.get('content-type') ?? '';
    // Esri answers a bad token with 200 and a JSON body sometimes: only an image is a tile.
    if (!response.ok || !/^image\/(jpeg|png|webp)\b/i.test(contentType)) {
      throw new Error(`Esri answered ${response.status} ${contentType.split(';')[0] ?? ''}`.trim());
    }
    const length = Number(response.headers.get('content-length') ?? 0);
    if (length > MAX_TILE_BYTES) throw new Error('Esri tile too large');
    const body = Buffer.from(await response.arrayBuffer());
    if (body.length === 0 || body.length > MAX_TILE_BYTES) throw new Error('Esri tile size');

    const keep = keepSeconds(response.headers.get('cache-control'), response.headers.get('age'));
    return {
      body,
      contentType: contentType.split(';')[0]!.trim().toLowerCase(),
      browserSeconds: Math.min(keep, MAX_BROWSER_SECONDS),
    };
  }
}

/** An error as text for a log: its name and message, never its cause's or stack's URLs. */
function describe(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return 'unknown error';
}
