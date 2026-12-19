import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Res,
  StreamableFile,
  UseFilters,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { z } from 'zod';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { DAY_THROTTLER } from '../../common/throttlers.js';
import type { AuthUser } from '../../common/types/auth-user.js';
import { SatelliteLimitFilter } from '../cruising/satellite-limit.filter.js';
import { PlacesBusyFilter } from './swipe-places.retry.filter.js';
import { SwipePlacesService, type PlacePage, type PlacesAnswer } from './swipe-places.service.js';

const DAY_MS = 24 * 60 * 60_000;
/** Per member: the two lookups and the page of a place. */
export const PLACE_LOOKUPS_PER_MINUTE = 30;
export const PLACE_PAGES_PER_MINUTE = 60;
export const PLACE_TILES_PER_MINUTE = 300;
export const PLACE_SATELLITE_PER_DAY = 1_500;

/**
 * The body is read by the service, after the gate: the order of the answers puts the 409 and the
 * 403 before a 400 on the body.
 */
const rawBody = z.unknown();

/** The location sticker's routes: two lookups, the page of a place and its map tiles. */
@ApiTags('swipe')
@ApiBearerAuth()
@UseFilters(PlacesBusyFilter)
@Controller('swipe')
export class SwipePlacesController {
  constructor(private readonly places: SwipePlacesService) {}

  /** The named places around a position: never cached. */
  @Post('places/nearby')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store, private')
  @Throttle({ default: { limit: PLACE_LOOKUPS_PER_MINUTE, ttl: 60_000 } })
  nearby(
    @CurrentUser() user: AuthUser,
    @Body({ schema: rawBody }) body: unknown,
  ): Promise<PlacesAnswer> {
    return this.places.nearby(user.id, body);
  }

  /** The places a text finds, with the position only as a bias. */
  @Post('places/search')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store, private')
  @Throttle({ default: { limit: PLACE_LOOKUPS_PER_MINUTE, ttl: 60_000 } })
  search(
    @CurrentUser() user: AuthUser,
    @Body({ schema: rawBody }) body: unknown,
  ): Promise<PlacesAnswer> {
    return this.places.search(user.id, body);
  }

  /** The place page, reached from a Flash the caller may see in the way the query says. */
  @Get('places/:key')
  @Header('Cache-Control', 'no-store, private')
  @Throttle({ default: { limit: PLACE_PAGES_PER_MINUTE, ttl: 60_000 } })
  page(
    @CurrentUser() user: AuthUser,
    @Param('key') key: string,
    @Query() query: Record<string, unknown>,
  ): Promise<PlacePage> {
    return this.places.page(user.id, key, query);
  }

  /** One satellite tile; declared before the generic route so `sat` is its own handler. */
  @Get('tiles/sat/:z/:x/:y')
  @UseFilters(SatelliteLimitFilter, PlacesBusyFilter)
  @Throttle({
    default: { limit: PLACE_TILES_PER_MINUTE, ttl: 60_000 },
    [DAY_THROTTLER]: { limit: PLACE_SATELLITE_PER_DAY, ttl: DAY_MS },
  })
  satelliteTile(
    @CurrentUser() user: AuthUser,
    @Param('z') zoom: string,
    @Param('x') x: string,
    @Param('y') y: string,
    @Query('t') token: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    return this.serve(user, 'sat', zoom, x, y, token, res);
  }

  /** One map tile of the place page. */
  @Get('tiles/:layer/:z/:x/:y')
  @Throttle({ default: { limit: PLACE_TILES_PER_MINUTE, ttl: 60_000 } })
  tile(
    @CurrentUser() user: AuthUser,
    @Param('layer') layer: string,
    @Param('z') zoom: string,
    @Param('x') x: string,
    @Param('y') y: string,
    @Query('t') token: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    return this.serve(user, layer, zoom, x, y, token, res);
  }

  private async serve(
    user: AuthUser,
    layer: string,
    zoom: string,
    x: string,
    y: string,
    token: unknown,
    res: Response,
  ): Promise<StreamableFile> {
    const tile = await this.places.tile(user.id, layer, zoom, x, y, token);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    return new StreamableFile(tile.body, { type: tile.contentType });
  }
}
