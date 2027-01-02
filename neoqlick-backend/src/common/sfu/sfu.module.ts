import { Module } from '@nestjs/common';
import { SfuCleanupService } from './sfu-cleanup.service.js';
import { SfuCapacityService } from './sfu-capacity.service.js';
import { SfuRevocationRepository } from './sfu-revocation.repository.js';
import { SfuRevocationService } from './sfu-revocation.service.js';
import { SfuRoomsService } from './sfu-rooms.service.js';
import { SfuSeatRepository } from './sfu-seat.repository.js';
import { SfuTokenService } from './sfu-token.service.js';
import { SfuWebhookController } from './sfu-webhook.controller.js';
import { SfuWebhookService } from './sfu-webhook.service.js';
import { LIVEKIT_EGRESS, livekitProviders } from './sfu.providers.js';

/**
 * What every feature that puts people in an SFU room shares: the LiveKit clients, rooms, tokens,
 * the one webhook and its dispatch, the capacity counter and the revocations. No feature imports
 * another: each imports this and registers its own room kind with `SfuWebhookService`.
 */
@Module({
  controllers: [SfuWebhookController],
  providers: [
    ...livekitProviders,
    SfuRoomsService,
    SfuTokenService,
    SfuWebhookService,
    SfuCapacityService,
    SfuSeatRepository,
    SfuRevocationService,
    SfuRevocationRepository,
    SfuCleanupService,
  ],
  exports: [
    LIVEKIT_EGRESS,
    SfuRoomsService,
    SfuTokenService,
    SfuWebhookService,
    SfuCapacityService,
    SfuRevocationService,
  ],
})
export class SfuModule {}
