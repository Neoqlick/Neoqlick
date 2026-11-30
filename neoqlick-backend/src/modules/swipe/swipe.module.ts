import { Module } from '@nestjs/common';
import { AdultModule } from '../adult/adult.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { SwipeSocialAdminController } from './swipe-social-admin.controller.js';
import { SocialGateGuard } from './swipe-social.gate.js';
import { SwipeSocialRepository } from './swipe-social.repository.js';
import { READY, SOCIAL_READY } from './swipe-social.rules.js';
import { SwipeSocialService } from './swipe-social.service.js';
import { SwipeAdminController } from './swipe-admin.controller.js';
import { SwipePushService } from './swipe-push.service.js';
import { SwipeController, SwipePublicController } from './swipe.controller.js';
import { SwipeRepository } from './swipe.repository.js';
import { SwipeService } from './swipe.service.js';
import { SwipeStorage } from './swipe.storage.js';

/** Swipe at swipe.neoqlick.com (architecture 4.10). */
@Module({
  imports: [AuthModule, AdultModule],
  controllers: [
    SwipePublicController,
    SwipeController,
    SwipeAdminController,
    SwipeSocialAdminController,
  ],
  providers: [
    SwipeService,
    SwipePushService,
    SwipeRepository,
    SwipeStorage,
    SwipeSocialService,
    SwipeSocialRepository,
    SocialGateGuard,
    { provide: SOCIAL_READY, useValue: READY },
  ],
  exports: [SwipeSocialService],
})
export class SwipeModule {}
