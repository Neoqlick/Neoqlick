import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { idParamSchema, type IdParam } from '../../common/schemas/common.schemas.js';
import type { AuthUser } from '../../common/types/auth-user.js';
import { sendMediaFile } from '../cruising/cruising-media.controller.js';
import { SwipeLiveRecordingService } from './swipe-live-recording.service.js';

/** The team's recordings of Lives: only the held ones, opened one at a time and each opening logged first. */
@ApiTags('admin: swipe live recordings')
@ApiBearerAuth()
@Roles('ADMIN')
@Throttle({ default: { limit: 60, ttl: 60_000 } })
@Controller('admin/swipe/live-recordings')
export class SwipeLiveRecordingAdminController {
  constructor(private readonly recordings: SwipeLiveRecordingService) {}

  @Get()
  list() {
    return this.recordings.heldList();
  }

  /** The log row is written before a byte is sent (503 when it cannot be). */
  @Get(':id/video')
  async video(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.recordings.openHeld(user, params.id, req.headers.range);
    sendMediaFile(res, file, { session: true });
  }

  @Post(':id/release')
  @HttpCode(HttpStatus.NO_CONTENT)
  release(@CurrentUser() user: AuthUser, @Param({ schema: idParamSchema }) params: IdParam) {
    return this.recordings.release(user, params.id);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@CurrentUser() user: AuthUser, @Param({ schema: idParamSchema }) params: IdParam) {
    return this.recordings.deleteHeld(user, params.id);
  }
}
