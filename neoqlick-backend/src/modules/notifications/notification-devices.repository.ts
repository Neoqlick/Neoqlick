import { Injectable } from '@nestjs/common';
import type { AdultApp, Locale } from '../../generated/prisma/enums.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { MAX_PUSH_DEVICES } from './notification.rules.js';

export interface NewDevice {
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  originApp: AdultApp;
  locale: Locale;
}

/** Push devices and each app's push switch. */
@Injectable()
export class NotificationDevicesRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** A person's devices, newest first; the endpoint is never part of what a caller shows. */
  devicesOf(userId: string, originApp?: AdultApp) {
    return this.prisma.pushSubscription.findMany({
      where: { userId, ...(originApp ? { originApp } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
  }

  /**
   * Adds a device of an app's origin. An endpoint that exists moves to this person (a shared
   * browser: the last signed-in account owns it) and keeps its origin up to date; past
   * `MAX_PUSH_DEVICES` the person's oldest go. Neither the app's switch nor any kind's choice is
   * touched here: whether subscribing turns the switch on is the caller's decision.
   */
  addDevice(device: NewDevice) {
    return this.prisma.$transaction(async (tx) => {
      const saved = await tx.pushSubscription.upsert({
        where: { endpoint: device.endpoint },
        create: device,
        update: {
          userId: device.userId,
          p256dh: device.p256dh,
          auth: device.auth,
          originApp: device.originApp,
          locale: device.locale,
        },
      });
      const keep = await tx.pushSubscription.findMany({
        where: { userId: device.userId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: MAX_PUSH_DEVICES,
        select: { id: true },
      });
      await tx.pushSubscription.deleteMany({
        where: { userId: device.userId, id: { notIn: keep.map((row) => row.id) } },
      });
      return saved;
    });
  }

  async removeByEndpoint(endpoint: string): Promise<number> {
    return (await this.prisma.pushSubscription.deleteMany({ where: { endpoint } })).count;
  }

  async removeOwned(userId: string, id: string): Promise<number> {
    return (await this.prisma.pushSubscription.deleteMany({ where: { id, userId } })).count;
  }

  async markAccepted(id: string, now: Date): Promise<void> {
    await this.prisma.pushSubscription.updateMany({ where: { id }, data: { lastAcceptedAt: now } });
  }

  appSetting(userId: string, app: AdultApp) {
    return this.prisma.notificationAppSetting.findUnique({
      where: { userId_app: { userId, app } },
    });
  }

  /** Writes an app's push switch. Off also deletes the person's devices of that origin. */
  setPushOn(userId: string, app: AdultApp, pushOn: boolean) {
    return this.prisma.$transaction(async (tx) => {
      await tx.notificationAppSetting.upsert({
        where: { userId_app: { userId, app } },
        create: { userId, app, pushOn },
        update: { pushOn },
      });
      if (!pushOn) await tx.pushSubscription.deleteMany({ where: { userId, originApp: app } });
    });
  }
}
