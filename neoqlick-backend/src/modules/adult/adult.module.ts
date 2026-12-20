import { Module } from '@nestjs/common';
import { CruisingMediaStorage } from '../cruising/cruising-media.storage.js';
import { CruisingRepository } from '../cruising/cruising.repository.js';
import { SwipeRepository } from '../swipe/swipe.repository.js';
import { SwipeStorage, VideochatPhotoStorage } from '../swipe/swipe.storage.js';
import { VideochatRepository } from '../videochat/videochat.repository.js';
import { AdultLinkRepository } from './adult-link.repository.js';
import { AdultLinkService } from './adult-link.service.js';
import { PROFILE_OPENABLE, ProfileOpenableRegistry } from './profile-openable.js';
import { AdultAdminService } from './adult-admin.service.js';
import { AdultEvents } from './adult-events.js';
import { AdultSafetyService } from './adult-safety.service.js';
import { AdultVerificationService } from './adult-verification.service.js';
import { AdultAdminController, AdultController } from './adult.controller.js';
import { AdultRepository } from './adult.repository.js';
import {
  AdultHoldStorage,
  AdultQuarantineStorage,
  AdultVerificationStorage,
} from './adult.storage.js';
import { AdultQuarantineFiles } from './adult-quarantine.files.js';
import { AdultQuarantineRepository } from './adult-quarantine.repository.js';
import { AdultQuarantineService } from './adult-quarantine.service.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { CallsDataModule } from '../calls/calls-data.module.js';

/**
 * What the three 18+ apps share: blocks, one verification, serious
 * suspensions, the team's cross-app history and digest. It imports no app module: it reaches the
 * apps' tables through their repositories (stateless, provided here too) and the app modules
 * import it.
 */
@Module({
  imports: [NotificationsModule, CallsDataModule],
  controllers: [AdultController, AdultAdminController],
  providers: [
    AdultEvents,
    AdultRepository,
    AdultSafetyService,
    AdultVerificationService,
    AdultAdminService,
    AdultLinkRepository,
    AdultLinkService,
    { provide: PROFILE_OPENABLE, useClass: ProfileOpenableRegistry },
    AdultVerificationStorage,
    AdultHoldStorage,
    AdultQuarantineStorage,
    AdultQuarantineRepository,
    AdultQuarantineFiles,
    AdultQuarantineService,
    CruisingRepository,
    SwipeRepository,
    VideochatRepository,
    CruisingMediaStorage,
    SwipeStorage,
    VideochatPhotoStorage,
  ],
  exports: [
    AdultEvents,
    AdultSafetyService,
    AdultVerificationService,
    AdultAdminService,
    AdultLinkService,
    PROFILE_OPENABLE,
  ],
})
export class AdultModule {}
