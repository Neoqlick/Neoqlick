import { Module } from '@nestjs/common';
import { NotificationDevicesRepository } from './notification-devices.repository.js';
import { NotificationsRepository } from './notifications.repository.js';
import { NotificationsService } from './notifications.service.js';

/** The notification centre and push devices shared by the three apps. */
@Module({
  providers: [NotificationsRepository, NotificationDevicesRepository, NotificationsService],
  exports: [NotificationsRepository, NotificationDevicesRepository, NotificationsService],
})
export class NotificationsModule {}
