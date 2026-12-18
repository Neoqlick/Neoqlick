import { Injectable } from '@nestjs/common';
import { NotificationDevicesRepository } from '../notifications/notification-devices.repository.js';
import { NotificationPushService } from '../notifications/notification-push.service.js';

/**
 * Cruising's way to Web Push, a thin caller of the shared push service: the devices and the
 * checks are the notification centre's. The texts name neither Cruising, a spot nor a person.
 */
@Injectable()
export class CruisingPushService {
  constructor(
    private readonly push: NotificationPushService,
    private readonly devices: NotificationDevicesRepository,
  ) {}

  get enabled(): boolean {
    return this.push.enabled;
  }

  /** Whether the member's Cruising push is on and a device of Cruising's host can be notified. */
  async hasDevice(userId: string): Promise<boolean> {
    if (!this.push.enabled) return false;
    const setting = await this.devices.appSetting(userId, 'CRUISING');
    if (!setting?.pushOn) return false;
    return (await this.devices.devicesFor(userId, 'CRUISING')).length > 0;
  }

  /**
   * A push with no entry in the centre (the safety timer, the check-up reminder): the same
   * discreet text, on the devices of Cruising's own host; returns how many accepted it.
   */
  direct(
    userId: string,
    options: { urgent: boolean; ttl: number; path: string },
    now?: Date,
  ): Promise<number> {
    return this.push.direct(userId, 'CRUISING', options, now);
  }
}
