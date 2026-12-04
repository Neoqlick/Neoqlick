import {
  BadRequestException,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Req,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../../common/decorators/public.decorator.js';
import type { RawBodyRequest } from '../../common/raw-body.js';
import { SwipeLiveSfuService } from './swipe-live-sfu.service.js';

/** Where LiveKit posts its webhooks (the Nginx of `api.` denies `/v1/internal/` from outside). */
export const LIVEKIT_WEBHOOK_PATH = /^\/v1\/internal\/livekit\/webhook$/;
export const LIVEKIT_WEBHOOK_LIMIT = 1024 * 1024;

/**
 * `POST /v1/internal/livekit/webhook`: public (no session) and authenticated by the signed
 * `Authorization` header and the body hash, verified by LiveKit's `WebhookReceiver`. Every join and
 * leave of a big room posts one, from one address: a ceiling of its own, high enough not to drop them.
 */
@ApiExcludeController()
@Public()
@Controller('internal/livekit')
export class SwipeLiveSfuController {
  constructor(private readonly sfu: SwipeLiveSfuService) {}

  @Post('webhook')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 6000, ttl: 60_000 } })
  async webhook(
    @Req() req: RawBodyRequest,
    @Headers('authorization') authorization: string | undefined,
  ): Promise<void> {
    if (!req.rawBody) throw new BadRequestException('Missing body');
    await this.sfu.handleWebhook(req.rawBody.toString('utf8'), authorization);
  }
}
