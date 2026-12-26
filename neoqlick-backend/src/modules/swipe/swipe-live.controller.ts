import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { idParamSchema, type IdParam } from '../../common/schemas/common.schemas.js';
import type { AuthUser } from '../../common/types/auth-user.js';
import {
  goLiveSchema,
  liveTicketSchema,
  startLiveSchema,
  type GoLiveInput,
  type LiveTicketInput,
  type StartLiveInput,
} from './swipe-live.schemas.js';
import {
  SwipeLiveService,
  type LiveCardView,
  type LiveListView,
  type LiveSummaryView,
  type LiveTicketView,
} from './swipe-live.service.js';

/** Swipe Live: live broadcasts. */
@ApiTags('swipe: live')
@ApiBearerAuth()
@Controller('swipe')
export class SwipeLiveController {
  constructor(private readonly live: SwipeLiveService) {}

  /** Active live streams the caller is allowed to watch. */
  @Get('live')
  // The page of Lives asks every 3 seconds.
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  list(@CurrentUser() user: AuthUser): Promise<LiveListView> {
    return this.live.list(user);
  }

  /** Starts a new live broadcast for the caller. */
  @Post('live')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  start(
    @CurrentUser() user: AuthUser,
    @Body({ schema: startLiveSchema }) body: StartLiveInput,
  ): Promise<LiveCardView> {
    return this.live.start(user, body);
  }

  /** The host's practice becomes the Live (their consent is the setup's own); 404 for anyone else. */
  @Post('live/:id/go')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  go(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
    @Body({ schema: goLiveSchema }) body: GoLiveInput,
  ): Promise<LiveCardView> {
    return this.live.goLive(user, params.id, new Date(), body.record);
  }

  /** Details of one active live stream. */
  @Get('live/:id')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  getOne(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<LiveCardView> {
    return this.live.getOne(user, params.id);
  }

  /** What the host reads when their Live has ended; 404 for anyone else, a Live still on and a practice. */
  @Get('live/:id/summary')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  summary(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<LiveSummaryView> {
    return this.live.summary(user.id, params.id);
  }

  /** Issues a single-use 30 s WebSocket ticket + ICE servers for joining or hosting a Live room. */
  @Post('live/:id/ticket')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  ticket(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
    @Body({ schema: liveTicketSchema }) body?: LiveTicketInput,
  ): Promise<LiveTicketView> {
    return this.live.issueTicket(user, params.id, new Date(), body?.stage === true);
  }

  /** Ends the caller's own Live stream (404 if it is not theirs or is gone). No entry gate, so nobody is trapped live. */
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
