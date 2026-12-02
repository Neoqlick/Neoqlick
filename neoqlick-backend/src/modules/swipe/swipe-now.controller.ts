import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { idParamSchema, type IdParam } from '../../common/schemas/common.schemas.js';
import type { AuthUser } from '../../common/types/auth-user.js';
import {
  nowInterestSchema,
  startNowSchema,
  type NowInterestInput,
  type StartNowInput,
} from './swipe-now.schemas.js';
import {
  SwipeNowService,
  type MyNowView,
  type NowInterestView,
  type NowListView,
} from './swipe-now.service.js';
import { SocialFeatureGate } from './swipe-social.gate.js';

/** Now: 404 while Now is off for the caller, except stopping. */
@ApiTags('swipe: now')
@ApiBearerAuth()
@Controller('swipe')
export class SwipeNowController {
  constructor(private readonly now: SwipeNowService) {}

  /** The cities open to the caller. */
  @Get('now/cities')
  @SocialFeatureGate('NOW')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  cities(@CurrentUser() user: AuthUser) {
    return this.now.cities(user);
  }

  /** My availability and, when I am on and enough people fit both ways, the cards. */
  @Get('now')
  @SocialFeatureGate('NOW')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  list(@CurrentUser() user: AuthUser): Promise<NowListView> {
    return this.now.list(user);
  }

  /** Starts Now: a city, an intention, an optional line and 60 or 120 minutes. No position. */
  @Put('now')
  @SocialFeatureGate('NOW')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  start(
    @CurrentUser() user: AuthUser,
    @Body({ schema: startNowSchema }) body: StartNowInput,
  ): Promise<MyNowView> {
    return this.now.start(user, body);
  }

  /** Stops Now. It is never off: no gate of the switch and none of the entry. */
  @Delete('now')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  stop(@CurrentUser() user: AuthUser): Promise<void> {
    return this.now.stop(user.id);
  }

  /** Records interest or pass on a Now card; creates a match when both are interested. */
  @Post('now/:id/interest')
  @HttpCode(HttpStatus.OK)
  @SocialFeatureGate('NOW')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  interest(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
    @Body({ schema: nowInterestSchema }) body: NowInterestInput,
  ): Promise<NowInterestView> {
    return this.now.interest(user, params.id, body);
  }
}
