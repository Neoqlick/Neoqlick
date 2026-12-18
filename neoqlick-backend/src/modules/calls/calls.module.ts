import { Module } from '@nestjs/common';
import { SfuModule } from '../../common/sfu/sfu.module.js';
import { AdultModule } from '../adult/adult.module.js';
import { CruisingModule } from '../cruising/cruising.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { SwipeModule } from '../swipe/swipe.module.js';
import { AdultCallsCleanupService } from './calls-cleanup.service.js';
import { CallsDataModule } from './calls-data.module.js';
import { CallsMedia } from './calls-media.service.js';
import { CallsStreams } from './calls-streams.js';
import { CallsController } from './calls.controller.js';
import { CallsService } from './calls.service.js';

/**
 * 1:1 video calls from a Swipe match or a Cruising conversation: routes, the state machine's
 * transactions, the ring timer and sweep, the event stream, the media on the shared SFU, and the
 * 30-day cleanup of the log.
 */
@Module({
  imports: [
    CallsDataModule,
    SfuModule,
    AdultModule,
    NotificationsModule,
    SwipeModule,
    CruisingModule,
  ],
  controllers: [CallsController],
  providers: [CallsService, CallsMedia, CallsStreams, AdultCallsCleanupService],
  exports: [CallsDataModule],
})
export class CallsModule {}
