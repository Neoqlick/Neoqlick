import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { idParamSchema, type IdParam } from '../../common/schemas/common.schemas.js';
import type { AuthUser } from '../../common/types/auth-user.js';
import { startLiveSchema, type StartLiveInput } from './swipe-live.schemas.js';
import { SwipeLiveService, type LiveCardView, type LiveTicketView } from './swipe-live.service.js';
import { SocialFeatureGate } from './swipe-social.gate.js';

/** Swipe Live: Instagram-style live broadcasts behind the LIVE social switch (ending is never off). */
@ApiTags('swipe: live')
@ApiBearerAuth()
@Controller('swipe')
export class SwipeLiveController {
  constructor(private readonly live: SwipeLiveService) {}

  /** Active live streams the caller is allowed to watch. */
  @Get('live')
  @SocialFeatureGate('LIVE')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  list(@CurrentUser() user: AuthUser): Promise<{ items: LiveCardView[] }> {
    return this.live.list(user);
  }

  /** Starts a new live broadcast for the caller. */
  @Post('live')
  @SocialFeatureGate('LIVE')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  start(
    @CurrentUser() user: AuthUser,
    @Body({ schema: startLiveSchema }) body: StartLiveInput,
  ): Promise<LiveCardView> {
    return this.live.start(user, body);
  }

  /** Details of one active live stream. */
  @Get('live/:id')
  @SocialFeatureGate('LIVE')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  getOne(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<LiveCardView> {
    return this.live.getOne(user, params.id);
  }

  /** Issues a single-use 30 s WebSocket ticket + ICE servers for joining or hosting a Live room. */
  @Post('live/:id/ticket')
  @HttpCode(HttpStatus.OK)
  @SocialFeatureGate('LIVE')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  ticket(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<LiveTicketView> {
    return this.live.issueTicket(user, params.id);
  }

  /** Ends the caller's own Live stream (404 if it is not theirs or is gone). Never off: no switch gate so nobody is trapped live. */
  @Post('live/:id/end')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  end(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<void> {
    return this.live.endByHost(user.id, params.id);
  }
}
