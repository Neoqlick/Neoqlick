import { Module } from '@nestjs/common';
import { AdultModule } from '../adult/adult.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { VideochatPhotoStorage } from '../swipe/swipe.storage.js';
import { GeoCountryService } from './geo-country.service.js';
import { VideochatAdminController } from './videochat-admin.controller.js';
import { VideochatController, VideochatPublicController } from './videochat.controller.js';
import { VideochatGateway } from './videochat.gateway.js';
import { VideochatPushService } from './videochat-push.service.js';
import { VideochatRepository } from './videochat.repository.js';
import { VideochatService } from './videochat.service.js';
import { VideochatStatsRepository } from './videochat-stats.repository.js';
import { VideochatStatsService } from './videochat-stats.service.js';
import { VideochatSuspiciousService } from './videochat-suspicious.service.js';
import { NotificationsModule } from '../notifications/notifications.module.js';

/** The random 1:1 video chat at videochat.neoqlick.com. */
@Module({
  imports: [AuthModule, AdultModule, NotificationsModule],
  controllers: [VideochatController, VideochatPublicController, VideochatAdminController],
  providers: [
    VideochatService,
    VideochatRepository,
    VideochatGateway,
    GeoCountryService,
    VideochatPushService,
    VideochatStatsService,
    VideochatStatsRepository,
    VideochatSuspiciousService,
    VideochatPhotoStorage,
  ],
})
export class VideochatModule {}
