import { Body, Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import type { AuthUser } from '../../common/types/auth-user.js';
import {
  addCitySchema,
  importCitiesSchema,
  type AddCityInput,
  type ImportCitiesInput,
} from './swipe-social.schemas.js';
import { SwipeSocialMetricsService } from './swipe-social-metrics.service.js';
import { SwipeSocialService } from './swipe-social.service.js';

/** The anonymous counters, the health numbers and Now's cities. */
@ApiTags('admin: swipe social')
@ApiBearerAuth()
@Roles('ADMIN')
@Throttle({ default: { limit: 60, ttl: 60_000 } })
@Controller('admin/swipe/social')
export class SwipeSocialAdminController {
  constructor(
    private readonly social: SwipeSocialService,
    private readonly metrics: SwipeSocialMetricsService,
  ) {}

  @Get('stats')
  stats() {
    return this.metrics.stats();
  }

  @Get('health')
  health() {
    return this.metrics.health();
  }

  @Get('cities')
  cities() {
    return this.social.cities();
  }

  @Post('cities')
  addCity(@CurrentUser() user: AuthUser, @Body({ schema: addCitySchema }) body: AddCityInput) {
    return this.social.addCity(user, body);
  }

  @Post('cities/import')
  @HttpCode(HttpStatus.OK)
  importCities(
    @CurrentUser() user: AuthUser,
    @Body({ schema: importCitiesSchema }) body: ImportCitiesInput,
  ) {
    return this.social.importCities(user, body);
  }
}
