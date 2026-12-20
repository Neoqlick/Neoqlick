import { Module } from '@nestjs/common';
import { AdultModule } from '../adult/adult.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { MulterModule } from '@nestjs/platform-express';
import { AppConfigService } from '../../config/app-config.service.js';
import { CruisingAdminController } from './cruising-admin.controller.js';
import { CruisingAlbumService } from './cruising-album.service.js';
import { CruisingCommunityController } from './cruising-community.controller.js';
import { CruisingCommunityRepository } from './cruising-community.repository.js';
import { CruisingCommunityService } from './cruising-community.service.js';
import { CruisingFfmpeg } from './cruising-ffmpeg.js';
import { CruisingInboxRepository } from './cruising-inbox.repository.js';
import { CruisingInboxService } from './cruising-inbox.service.js';
import { CruisingInsightsController } from './cruising-insights.controller.js';
import { CruisingInsightsService } from './cruising-insights.service.js';
import {
  CruisingMediaAdminController,
  CruisingMediaController,
} from './cruising-media.controller.js';
import { CruisingMapController } from './cruising-map.controller.js';
import { EsriTileService } from './esri-tile.service.js';
import { EsriUsageRepository } from './esri-usage.repository.js';
import { MapTokenService } from './map-token.service.js';
import { CruisingMediaRepository } from './cruising-media.repository.js';
import { CruisingMediaService } from './cruising-media.service.js';
import { CruisingMediaStorage } from './cruising-media.storage.js';
import { CruisingNotificationsController } from './cruising-notifications.controller.js';
import { CruisingNotificationsRepository } from './cruising-notifications.repository.js';
import { CruisingNotificationsService } from './cruising-notifications.service.js';
import { CruisingOnboardingService } from './cruising-onboarding.service.js';
import { CruisingPushService } from './cruising-push.service.js';
import {
  CruisingRoomsAdminController,
  CruisingRoomsController,
} from './cruising-rooms.controller.js';
import { CruisingRoomsRepository } from './cruising-rooms.repository.js';
import { CruisingRoomsService } from './cruising-rooms.service.js';
import {
  CruisingSafetyAdminController,
  CruisingSafetyController,
  CruisingSafetyPublicController,
} from './cruising-safety.controller.js';
import { CruisingSafetyRepository } from './cruising-safety.repository.js';
import { CruisingSafetyService } from './cruising-safety.service.js';
import {
  CruisingOnboardingController,
  CruisingStatsAdminController,
} from './cruising-stats.controller.js';
import { CruisingStatsRepository } from './cruising-stats.repository.js';
import { CruisingStatsService } from './cruising-stats.service.js';
import { CruisingSocialController } from './cruising-social.controller.js';
import { CruisingSocialService } from './cruising-social.service.js';
import { CruisingWinksService } from './cruising-winks.service.js';
import { CruisingController, CruisingPublicController } from './cruising.controller.js';
import { CruisingRepository } from './cruising.repository.js';
import { CruisingService } from './cruising.service.js';
import { CruisingProfileOpenable } from './cruising-profile-openable.js';
import { OsmAdminController, OsmPublicController } from './osm/osm.controller.js';
import { OsmExtractor, OsmiumExtractor } from './osm/osm-extract.js';
import { OsmDownloader, FetchOsmHttp, HttpOsmDownloader } from './osm/osm-fetch.js';
import { OsmDataService } from './osm/osm-data.service.js';
import { OsmImportService } from './osm/osm-import.service.js';
import { OsmQueueService } from './osm/osm-queue.service.js';
import { OsmRepository } from './osm/osm.repository.js';
import { NotificationsModule } from '../notifications/notifications.module.js';

/** Cruising at cruising.neoqlick.com. */
@Module({
  imports: [
    // The shared safety of the 18+ apps.
    AdultModule,
    // The notification centre and push devices shared by the three apps.
    NotificationsModule,
    // The account's username is the Cruising name by default (owner's feedback 2026-11-17).
    AuthModule,
    // Uploads (up to 100 MB videos) are written to the private work folder as they arrive, never
    // held in memory; the service deletes each one or moves it into the transcoding queue.
    MulterModule.registerAsync({
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => ({
        storage: new CruisingMediaStorage(config).uploadEngine(),
      }),
    }),
  ],
  controllers: [
    CruisingPublicController,
    CruisingController,
    CruisingSocialController,
    CruisingInsightsController,
    CruisingCommunityController,
    CruisingMediaController,
    CruisingAdminController,
    CruisingMediaAdminController,
    CruisingSafetyPublicController,
    CruisingSafetyController,
    CruisingSafetyAdminController,
    CruisingRoomsController,
    CruisingRoomsAdminController,
    CruisingNotificationsController,
    CruisingOnboardingController,
    CruisingStatsAdminController,
    CruisingMapController,
    OsmAdminController,
    OsmPublicController,
  ],
  providers: [
    CruisingProfileOpenable,
    EsriTileService,
    EsriUsageRepository,
    MapTokenService,
    CruisingService,
    CruisingSocialService,
    CruisingInsightsService,
    CruisingCommunityService,
    CruisingMediaService,
    CruisingPushService,
    CruisingSafetyService,
    CruisingSafetyRepository,
    CruisingRepository,
    CruisingCommunityRepository,
    CruisingMediaRepository,
    CruisingMediaStorage,
    CruisingFfmpeg,
    CruisingAlbumService,
    CruisingRoomsService,
    CruisingRoomsRepository,
    CruisingNotificationsService,
    CruisingNotificationsRepository,
    CruisingWinksService,
    CruisingStatsRepository,
    CruisingStatsService,
    CruisingOnboardingService,
    CruisingInboxService,
    CruisingInboxRepository,
    OsmRepository,
    OsmImportService,
    OsmQueueService,
    OsmDataService,
    {
      provide: OsmDownloader,
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) =>
        new HttpOsmDownloader(new FetchOsmHttp(), config.osmExtractBaseUrl),
    },
    {
      provide: OsmExtractor,
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => new OsmiumExtractor(config.osmiumBin),
    },
  ],
  // The inbox's read-only query, the report of a video call (its conversation's own report) and the
  // satellite tiles for Swipe's place page.
  exports: [CruisingInboxService, CruisingService, EsriTileService],
})
export class CruisingModule {}
