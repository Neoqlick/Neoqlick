import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import type { AuthUser } from '../../common/types/auth-user.js';
import {
  addCitySchema,
  addInviteSchema,
  cityParamSchema,
  importCitiesSchema,
  inviteParamSchema,
  invitesQuerySchema,
  setCityStageSchema,
  setSwitchSchema,
  type AddCityInput,
  type AddInviteInput,
  type CityParam,
  type ImportCitiesInput,
  type InviteParam,
  type InvitesQuery,
  type SetCityStageInput,
  type SetSwitchInput,
} from './swipe-social.schemas.js';
import { SwipeSocialMetricsService } from './swipe-social-metrics.service.js';
import { SwipeSocialService } from './swipe-social.service.js';

/** The switch of Flash and Now, who is invited and Now's cities (architecture 6.2.1.9). */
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

  @Get('switch')
  switches() {
    return this.social.switches();
  }

  @Put('switch')
  setSwitch(
    @CurrentUser() user: AuthUser,
    @Body({ schema: setSwitchSchema }) body: SetSwitchInput,
  ) {
    return this.social.setStage(user, body.feature, body.stage);
  }

  @Get('invites')
  invites(@Query({ schema: invitesQuerySchema }) query: InvitesQuery) {
    return this.social.invites(query.feature);
  }

  @Post('invites')
  invite(@CurrentUser() user: AuthUser, @Body({ schema: addInviteSchema }) body: AddInviteInput) {
    return this.social.invite(user, body);
  }

  @Delete('invites/:feature/:userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  uninvite(
    @CurrentUser() user: AuthUser,
    @Param({ schema: inviteParamSchema }) params: InviteParam,
  ): Promise<void> {
    return this.social.uninvite(user, params.userId, params.feature);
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

  @Patch('cities/:id')
  setCityStage(
    @CurrentUser() user: AuthUser,
    @Param({ schema: cityParamSchema }) params: CityParam,
    @Body({ schema: setCityStageSchema }) body: SetCityStageInput,
  ) {
    return this.social.setCityStage(user, params.id, body.stage);
  }
}
