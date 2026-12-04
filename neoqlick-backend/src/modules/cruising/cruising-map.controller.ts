import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
  UseFilters,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { CountBySubscriber } from '../../common/decorators/count-by-subscriber.decorator.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { DAY_THROTTLER } from '../../common/throttlers.js';
import { mapTokenSchema, type MapTokenInput } from './cruising-map.schemas.js';
import { EsriTileService } from './esri-tile.service.js';
import { MapTokenService } from './map-token.service.js';
import { parseTile } from './map-tiles.rules.js';
import { SatelliteLimitFilter } from './satellite-limit.filter.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Per visitor's address (architecture 6.3). */
export const SATELLITE_TILES_PER_MINUTE = 600;
export const SATELLITE_TILES_PER_DAY = 1_500;
export const MAP_TOKENS_PER_HOUR = 6;

export interface MapTokenView {
  /** False when satellite is off or paused: the map draws no toggle. */
  satellite: boolean;
  token: string | null;
  expiresAt: string | null;
}

/** The satellite view's two public routes (architecture 6.3, decision 61). */
@ApiTags('cruising')
@Public()
@Controller('cruising/map')
export class CruisingMapController {
  constructor(
    private readonly tokens: MapTokenService,
    private readonly tiles: EsriTileService,
  ) {}

  /**
   * A map token for the page being rendered. Called by the website's server with the visitor's
   * address forwarded (`forwardClientIp`); the token is bound to that address's network.
   */
  @Post('token')
  @CountBySubscriber()
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @Throttle({
    default: { limit: MAP_TOKENS_PER_HOUR, ttl: 60 * 60_000 },
  })
  async token(
    @Body({ schema: mapTokenSchema }) body: MapTokenInput,
    @Req() req: Request,
  ): Promise<MapTokenView> {
    const off: MapTokenView = { satellite: false, token: null, expiresAt: null };
    if (!(await this.tiles.available())) return off;
    const issued = this.tokens.issue(req.ip, body.bbox);
    return issued ? { satellite: true, ...issued } : off;
  }

  /** One satellite tile (zoom 1 to 18). Without a good token, or without the key: 404. */
  @Get('satellite/:z/:x/:y')
  @CountBySubscriber()
  @UseFilters(SatelliteLimitFilter)
  @Throttle({
    default: { limit: SATELLITE_TILES_PER_MINUTE, ttl: 60_000 },
    [DAY_THROTTLER]: { limit: SATELLITE_TILES_PER_DAY, ttl: DAY_MS },
  })
  async tile(
    @Param('z') z: string,
    @Param('x') x: string,
    @Param('y') y: string,
    @Query('t') token: string | undefined,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const tile = parseTile(z, x, y);
    if (!this.tiles.configured || !tile || typeof token !== 'string') throw new NotFoundException();
    this.tokens.consume(token, req.ip, tile);
    const served = await this.tiles.tile(tile);
    res.setHeader(
      'Cache-Control',
      served.browserSeconds > 0 ? `private, max-age=${served.browserSeconds}` : 'no-store',
    );
    return new StreamableFile(served.body, { type: served.contentType });
  }
}
