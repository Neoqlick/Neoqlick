import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { idParamSchema, type IdParam } from '../../common/schemas/common.schemas.js';
import type { AuthUser } from '../../common/types/auth-user.js';
import { sendMediaFile } from '../cruising/cruising-media.controller.js';
import {
  recordingFileQuerySchema,
  recordingsQuerySchema,
  type RecordingFileQuery,
  type RecordingsQuery,
} from './swipe-live-recording.schemas.js';
import { SwipeLiveRecordingService, type RecordingView } from './swipe-live-recording.service.js';

/** The host's private archive of recorded Lives: only they open it, and the session decides every request. */
@ApiTags('swipe: live recordings')
@ApiBearerAuth()
@Controller('swipe/live-recordings')
export class SwipeLiveRecordingController {
  constructor(private readonly recordings: SwipeLiveRecordingService) {}

  @Get()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  list(
    @CurrentUser() user: AuthUser,
    @Query({ schema: recordingsQuerySchema }) query: RecordingsQuery,
  ): Promise<{ items: RecordingView[]; next: string | null }> {
    return this.recordings.list(user, query.after ?? null);
  }

  @Get(':id')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  getOne(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<RecordingView> {
    return this.recordings.get(user, params.id);
  }

  /** Deleted at once for the host (404 from now on); the files go within 30 minutes of the Live's end. */
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  remove(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<void> {
    return this.recordings.removeMine(user, params.id);
  }

  /** The file, with `Range` (200, 206, 416); `?download=1` asks for an attachment. */
  @Get(':id/video')
  // A player asks for many ranges of one file.
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  async video(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
    @Query({ schema: recordingFileQuerySchema }) query: RecordingFileQuery,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.recordings.file(user, params.id, req.headers.range);
    sendMediaFile(res, file, { download: query.download === '1', session: true });
  }
}
