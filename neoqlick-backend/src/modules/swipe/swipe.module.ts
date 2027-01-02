import { Module } from '@nestjs/common';
import { AdultModule } from '../adult/adult.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { ARCHIVE_TERMS_FROM, ARCHIVE_TERMS_FROM_DEFAULT } from './swipe-archive.rules.js';
import { SwipeArchiveRepository } from './swipe-archive.repository.js';
import { SwipeInboxRepository } from './swipe-inbox.repository.js';
import { SwipeInboxService } from './swipe-inbox.service.js';
import { SwipeHighlightController } from './swipe-highlight.controller.js';
import { SwipeHighlightRepository } from './swipe-highlight.repository.js';
import { SwipeHighlightService } from './swipe-highlight.service.js';
import { SwipeFlashLifeRepository } from './swipe-flash-life.repository.js';
import { SwipeFlashLifeService } from './swipe-flash-life.service.js';
import { SwipeFlashModRepository } from './swipe-flash-mod.repository.js';
import { SwipeFlashModService } from './swipe-flash-mod.service.js';
import { SwipeHeldCasesRepository } from './swipe-held-cases.repository.js';
import { SwipeHeldCasesService } from './swipe-held-cases.service.js';
import { SwipeNoticesRepository } from './swipe-notices.repository.js';
import { SwipeNoticesService } from './swipe-notices.service.js';
import { SwipeSocialMetricsRepository } from './swipe-social-metrics.repository.js';
import { SwipeSocialMetricsService } from './swipe-social-metrics.service.js';
import { SwipeFlashViewRepository } from './swipe-flash-view.repository.js';
import { SwipeFlashViewService } from './swipe-flash-view.service.js';
import { SwipeFlashRepository } from './swipe-flash.repository.js';
import { DEFAULT_FLASH_LIMITS, FLASH_LIMITS } from './swipe-flash.rules.js';
import { SwipeFlashService } from './swipe-flash.service.js';
import { SwipeFlashAnswerRepository } from './swipe-flash-answer.repository.js';
import { SwipeFlashAnswerService } from './swipe-flash-answer.service.js';
import { SfuModule } from '../../common/sfu/sfu.module.js';
import { SwipeLiveController } from './swipe-live.controller.js';
import { SwipeLiveRecordingController } from './swipe-live-recording.controller.js';
import { SwipeLiveRecordingAdminController } from './swipe-live-recording-admin.controller.js';
import { SwipeLiveRecordingRepository } from './swipe-live-recording.repository.js';
import { SwipeLiveRecordingService } from './swipe-live-recording.service.js';
import { SwipeLiveScheduleController } from './swipe-live-schedule.controller.js';
import { SwipeLiveScheduleRepository } from './swipe-live-schedule.repository.js';
import { SwipeLiveScheduleService } from './swipe-live-schedule.service.js';
import { SwipeLiveHiddenWordsController } from './swipe-live-hidden-words.controller.js';
import { SwipeLiveHiddenWordsRepository } from './swipe-live-hidden-words.repository.js';
import { SwipeLiveHiddenWordsService } from './swipe-live-hidden-words.service.js';
import { SwipeLiveGateway } from './swipe-live.gateway.js';
import { SwipeLiveGuestRepository } from './swipe-live-guest.repository.js';
import { SwipeLiveGuestService } from './swipe-live-guest.service.js';
import { SwipeLiveRoomService } from './swipe-live-room.service.js';
import { SwipeLiveStageService } from './swipe-live-stage.service.js';
import { SwipeLiveRepository } from './swipe-live.repository.js';
import { SwipeLiveService } from './swipe-live.service.js';
import { SwipeLiveSfuRepository } from './swipe-live-sfu.repository.js';
import { SwipeLiveSfuService } from './swipe-live-sfu.service.js';
import { SwipeLiveStartService } from './swipe-live-start.service.js';
import { SwipeNowController } from './swipe-now.controller.js';
import { SwipeNowRepository } from './swipe-now.repository.js';
import { SwipeNowService } from './swipe-now.service.js';
import { SwipeSocialAdminController } from './swipe-social-admin.controller.js';
import { SwipeSocialRepository } from './swipe-social.repository.js';
import { SwipeSocialService } from './swipe-social.service.js';
import { SwipeAdminController } from './swipe-admin.controller.js';
import { SwipePhotoRepository } from './swipe-photo.repository.js';
import { SwipePushService } from './swipe-push.service.js';
import { SwipeController, SwipePublicController } from './swipe.controller.js';
import { SwipeRepository } from './swipe.repository.js';
import { SwipeService } from './swipe.service.js';
import { FlashStorage, SwipeStorage } from './swipe.storage.js';
import { SwipeProfileOpenable } from './swipe-profile-openable.js';
import { CruisingModule } from '../cruising/cruising.module.js';
import { SwipePlacesController } from './swipe-places.controller.js';
import { PlaceMapTokens } from './swipe-places.map-token.js';
import { SwipePlacesRepository } from './swipe-places.repository.js';
import { SwipePlacesService } from './swipe-places.service.js';
import { PlacesUpstream } from './swipe-places.upstream.js';
import { SwipeTilesService } from './swipe-tiles.service.js';
import { NotificationsModule } from '../notifications/notifications.module.js';

/** Swipe at swipe.neoqlick.com. */
@Module({
  imports: [AuthModule, AdultModule, NotificationsModule, SfuModule, CruisingModule],
  controllers: [
    SwipePublicController,
    SwipeController,
    SwipeHighlightController,
    SwipeAdminController,
    SwipeSocialAdminController,
    SwipeNowController,
    SwipeLiveController,
    SwipeLiveHiddenWordsController,
    SwipeLiveScheduleController,
    SwipeLiveRecordingController,
    SwipeLiveRecordingAdminController,
    SwipePlacesController,
  ],
  providers: [
    SwipeProfileOpenable,
    SwipeService,
    SwipePushService,
    SwipeRepository,
    SwipePhotoRepository,
    SwipeStorage,
    FlashStorage,
    SwipeFlashService,
    SwipeFlashAnswerRepository,
    SwipeFlashAnswerService,
    SwipeFlashRepository,
    SwipeNowService,
    SwipeNowRepository,
    SwipeLiveService,
    SwipeLiveRepository,
    SwipeLiveGateway,
    SwipeLiveGuestService,
    SwipeLiveRecordingRepository,
    SwipeLiveRecordingService,
    SwipeLiveGuestRepository,
    SwipeLiveHiddenWordsService,
    SwipeLiveHiddenWordsRepository,
    SwipeLiveScheduleService,
    SwipeLiveScheduleRepository,
    SwipeLiveStageService,
    SwipeLiveRoomService,
    SwipeLiveSfuService,
    SwipeLiveSfuRepository,
    SwipeLiveStartService,
    SwipeHighlightService,
    SwipeHighlightRepository,
    SwipeArchiveRepository,
    { provide: ARCHIVE_TERMS_FROM, useValue: ARCHIVE_TERMS_FROM_DEFAULT },
    SwipeFlashLifeService,
    SwipeFlashLifeRepository,
    SwipeFlashModService,
    SwipeFlashModRepository,
    SwipeNoticesService,
    SwipeNoticesRepository,
    SwipeSocialMetricsService,
    SwipeSocialMetricsRepository,
    SwipeHeldCasesService,
    SwipeHeldCasesRepository,
    SwipeFlashViewService,
    SwipeFlashViewRepository,
    SwipePlacesService,
    SwipePlacesRepository,
    PlacesUpstream,
    SwipeTilesService,
    PlaceMapTokens,
    { provide: FLASH_LIMITS, useValue: { ...DEFAULT_FLASH_LIMITS } },
    SwipeSocialService,
    SwipeSocialRepository,
    SwipeInboxService,
    SwipeInboxRepository,
  ],
  // The inbox's read-only query, and the report of a video call (its conversation's own report).
  exports: [SwipeInboxService, SwipeService],
})
export class SwipeModule {}
