import { Module } from '@nestjs/common';
import { NotificationCentreService } from './notification-centre.service.js';
import { NotificationDevicesRepository } from './notification-devices.repository.js';
import { NotificationPreferencesRepository } from './notification-preferences.repository.js';
import { NotificationPushService } from './notification-push.service.js';
import { NotificationsCleanupService } from './notifications-cleanup.service.js';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsRepository } from './notifications.repository.js';
import { NotificationsService } from './notifications.service.js';

/** The notification centre and push devices shared by the three apps. */
@Module({
  controllers: [NotificationsController],
  providers: [
    NotificationsRepository,
    NotificationDevicesRepository,
    NotificationPreferencesRepository,
    NotificationsService,
    NotificationPushService,
    NotificationCentreService,
    NotificationsCleanupService,
  ],
  exports: [
    NotificationsRepository,
    NotificationDevicesRepository,
    NotificationPreferencesRepository,
    NotificationsService,
    NotificationPushService,
    NotificationCentreService,
  ],
})
export class NotificationsModule {}
