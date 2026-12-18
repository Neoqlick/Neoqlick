import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import type { AuthUser } from '../../common/types/auth-user.js';
import type { CallStreamView, StreamHandle } from './calls-streams.js';
import { CallsService, type StartedCall } from './calls.service.js';
import {
  callAppQuerySchema,
  callIdParamSchema,
  callReportSchema,
  startCallSchema,
  type CallAppQuery,
  type CallIdParam,
  type CallReportInput,
  type StartCallInput,
} from './calls.schemas.js';

/**
 * 1:1 video calls from a Swipe match or a Cruising conversation. Any signed-in account; the app's
 * own gate (entered, current rules, a name, not suspended) is checked by the service for the call's
 * app. The routes never say why a call was not answered.
 */
@ApiTags('calls')
@ApiBearerAuth()
@Roles('CLIENT', 'ADMIN')
@Controller('calls')
export class CallsController {
  constructor(private readonly calls: CallsService) {}

  @Post()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  start(
    @CurrentUser() user: AuthUser,
    @Body({ schema: startCallSchema }) body: StartCallInput,
  ): Promise<StartedCall> {
    return this.calls.start(user.id, body);
  }

  @Get('current')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  current(
    @CurrentUser() user: AuthUser,
    @Query({ schema: callAppQuerySchema }) query: CallAppQuery,
  ): Promise<{ call: CallStreamView | null }> {
    return this.calls.current(user.id, query.app);
  }

  /**
   * The server-sent events of one app: a snapshot first, then `call.ringing`, `call.state`,
   * `call.accepted` and `call.ended`. A comment line every 25 seconds keeps it open. At most five
   * per account; closed when the session or the person's standing ends.
   */
  @Get('events')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async events(
    @CurrentUser() user: AuthUser,
    @Query({ schema: callAppQuerySchema }) query: CallAppQuery,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    // The checks (the gate, the limit of five) answer as problem details, so no header is sent
    // before they pass: the first write (the snapshot) opens the stream.
    let started = false;
    const start = () => {
      if (started) return;
      started = true;
      res.status(HttpStatus.OK);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'private, no-store, no-transform');
      res.setHeader('X-Accel-Buffering', 'no');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders();
    };
    // The listener comes before the await: a client that leaves while the snapshot is read must
    // not leave its slot taken for good.
    let gone = false;
    let opened: StreamHandle | undefined;
    req.on('close', () => {
      gone = true;
      if (opened) this.calls.closeStream(opened);
    });
    const handle = await this.calls.openStream(user.id, query.app, user.sessionId, {
      write: (chunk) => {
        // A response that is already closed is a stream that is gone: the hub releases it.
        if (res.destroyed || res.writableEnded) throw new Error('The stream is closed');
        start();
        return res.write(chunk);
      },
      end: () => res.end(),
    });
    opened = handle;
    if (gone || req.destroyed || res.destroyed || res.writableEnded) {
      this.calls.closeStream(handle);
      return;
    }
    start();
  }

  @Post(':id/accept')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  accept(
    @CurrentUser() user: AuthUser,
    @Param({ schema: callIdParamSchema }) params: CallIdParam,
  ): Promise<void> {
    return this.calls.accept(user.id, params.id);
  }

  @Post(':id/decline')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  decline(
    @CurrentUser() user: AuthUser,
    @Param({ schema: callIdParamSchema }) params: CallIdParam,
  ): Promise<void> {
    return this.calls.decline(user.id, params.id);
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  cancel(
    @CurrentUser() user: AuthUser,
    @Param({ schema: callIdParamSchema }) params: CallIdParam,
  ): Promise<void> {
    return this.calls.cancel(user.id, params.id);
  }

  @Post(':id/end')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  end(
    @CurrentUser() user: AuthUser,
    @Param({ schema: callIdParamSchema }) params: CallIdParam,
  ): Promise<void> {
    return this.calls.end(user.id, params.id);
  }

  /** The only route that returns a media token (120 seconds), re-checked at every issue. */
  @Post(':id/token')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  token(
    @CurrentUser() user: AuthUser,
    @Param({ schema: callIdParamSchema }) params: CallIdParam,
  ): Promise<{ media: { url: string; token: string }; expiresIn: number }> {
    return this.calls.token(user.id, params.id);
  }

  @Post(':id/report')
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  report(
    @CurrentUser() user: AuthUser,
    @Param({ schema: callIdParamSchema }) params: CallIdParam,
    @Body({ schema: callReportSchema }) body: CallReportInput,
  ): Promise<void> {
    return this.calls.report(user.id, params.id, body);
  }

  @Post(':id/block')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  block(
    @CurrentUser() user: AuthUser,
    @Param({ schema: callIdParamSchema }) params: CallIdParam,
  ): Promise<void> {
    return this.calls.block(user.id, params.id);
  }
}
