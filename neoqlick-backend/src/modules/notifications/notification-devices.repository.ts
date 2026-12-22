import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import type { AdultApp, Locale } from '../../generated/prisma/enums.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { devicesReceiving, MAX_PUSH_DEVICES } from './notification.rules.js';

type Tx = Prisma.TransactionClient;

export interface NewDevice {
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  /** The app whose switch the person turned on. */
  originApp: AdultApp;
  /** Made by the app host's worker, which the three apps share. */
  appHost: boolean;
  locale: Locale;
}

/** How many devices each old table kept a person to; the write-back keeps its own limit. */
const OLD_LIMIT: Record<AdultApp, number> = { CRUISING: 5, SWIPE: 10, VIDEOCHAT: 10 };

/** The old Swipe and Videochat tables knew two languages. */
const oldLocale = (locale: Locale): string => (locale === 'ES' ? 'es' : 'en');

/**
 * Deletes the devices that match, and their copies in the old tables until the contract step (a
 * device exists there only while it exists here, so a revert finds the same ones). The one way a
 * device leaves, whatever the reason: a removal, a switch turned off, a push service's 404 or 410,
 * a sign-out of every device or a new password.
 *
 * A removal of a whole person's devices (`userId`, and `originApp` for one app) also sweeps the old
 * tables by person (by the app's own table for one app), so an old row that has no counterpart
 * here (written by the old release, say) does not outlive the removal either.
 */
export async function removeDevicesWhere(
  tx: Tx,
  where: Prisma.PushSubscriptionWhereInput,
): Promise<number> {
  const rows = await tx.pushSubscription.findMany({ where, select: { id: true, endpoint: true } });
  if (rows.length > 0) {
    await tx.pushSubscription.deleteMany({ where: { id: { in: rows.map((row) => row.id) } } });
    const endpoint = { in: rows.map((row) => row.endpoint) };
    await tx.cruisingPushSubscription.deleteMany({ where: { endpoint } });
    await tx.swipePushSubscription.deleteMany({ where: { endpoint } });
    await tx.videochatPushSubscription.deleteMany({ where: { endpoint } });
  }
  const whole =
    typeof where.userId === 'string' && where.id === undefined && where.endpoint === undefined;
  if (whole) {
    const userId = where.userId as string;
    const app = typeof where.originApp === 'string' ? where.originApp : undefined;
    if (!app || app === 'CRUISING')
      await tx.cruisingPushSubscription.deleteMany({ where: { userId } });
    if (!app || app === 'SWIPE') await tx.swipePushSubscription.deleteMany({ where: { userId } });
    if (!app || app === 'VIDEOCHAT') {
      await tx.videochatPushSubscription.deleteMany({ where: { userId } });
    }
  }
  return rows.length;
}

/** Writes a device into the old table of its app and keeps that table to its old limit. */
async function writeBack(tx: Tx, device: NewDevice, now: Date): Promise<void> {
  const { userId, endpoint, p256dh, auth } = device;
  if (device.originApp === 'CRUISING') {
    await tx.cruisingPushSubscription.upsert({
      where: { endpoint },
      create: { userId, endpoint, p256dh, auth, createdAt: now },
      update: { userId, p256dh, auth },
    });
    const extra = await tx.cruisingPushSubscription.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      skip: OLD_LIMIT.CRUISING,
      select: { id: true },
    });
    await tx.cruisingPushSubscription.deleteMany({ where: { id: { in: extra.map((r) => r.id) } } });
    return;
  }
  const data = { userId, endpoint, p256dh, auth, locale: oldLocale(device.locale) };
  const update = { userId, p256dh, auth, locale: data.locale };
  if (device.originApp === 'SWIPE') {
    await tx.swipePushSubscription.upsert({ where: { endpoint }, create: data, update });
    const extra = await tx.swipePushSubscription.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      skip: OLD_LIMIT.SWIPE,
      select: { id: true },
    });
    await tx.swipePushSubscription.deleteMany({ where: { id: { in: extra.map((r) => r.id) } } });
    return;
  }
  await tx.videochatPushSubscription.upsert({ where: { endpoint }, create: data, update });
  const extra = await tx.videochatPushSubscription.findMany({
    where: { userId },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    skip: OLD_LIMIT.VIDEOCHAT,
    select: { id: true },
  });
  await tx.videochatPushSubscription.deleteMany({ where: { id: { in: extra.map((r) => r.id) } } });
}

/** Writes the old column that an app's kind still mirrors (until the contract step). */
export async function writeBackPeak(tx: Tx, userId: string, on: boolean): Promise<void> {
  // Only a row that differs is written (and no UPDATE is sent for a same-value change).
  const row = await tx.videochatProfile.findUnique({
    where: { userId },
    select: { peakAlerts: true },
  });
  if (row && row.peakAlerts !== on) {
    await tx.videochatProfile.update({ where: { userId }, data: { peakAlerts: on } });
  }
}

export interface Subscription {
  device: NewDevice;
  /** Default-off kinds of the app the pressed screen offered: only ever turned on. */
  enableKinds: string[];
  timeZone?: string;
  now: Date;
}

/** Push devices and each app's push switch. */
@Injectable()
export class NotificationDevicesRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * A person's devices, newest first; the endpoint is never part of what a caller shows. With an
   * app, those that receive it: its own host's and the app host's.
   */
  devicesOf(userId: string, app?: AdultApp) {
    return this.prisma.pushSubscription.findMany({
      where: { userId, ...(app ? devicesReceiving(app) : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
  }

  /**
   * Whether this exact endpoint is stored for this person and app: one indexed read, the same
   * whatever the answer, and nothing about another account's row ever comes back. Asked from the
   * app host, its device is every app's.
   */
  async holdsDevice(
    userId: string,
    originApp: AdultApp,
    endpoint: string,
    appHost = false,
  ): Promise<boolean> {
    const row = await this.prisma.pushSubscription.findFirst({
      where: { endpoint, userId, ...(appHost ? { appHost } : { originApp }) },
      select: { id: true },
    });
    return row !== null;
  }

  /** The devices an app's push goes to, for one person. */
  devicesFor(userId: string, app: AdultApp) {
    return this.devicesOf(userId, app);
  }

  /**
   * Subscribing, in one transaction: the device (an endpoint that exists moves to this person and
   * keeps its origin up to date; past `MAX_PUSH_DEVICES` the person's oldest go), the app's switch
   * on, the default-off kinds the screen offered (only their `push`, never a kind that is already
   * chosen otherwise and never a `centre`), the browser's zone when it sent one, and the old
   * structures written back. A kind the person turned on or off before is left as it is, apart
   * from `enableKinds`, which is an explicit act.
   *
   * The app host's device is one for the three apps: a second app's switch finds the same row and
   * never changes its `originApp` nor its `appHost`. On a shared browser the next account gets a
   * row of its own, so it never sees which app the last one turned on. The old tables never hold
   * such a device: the code that reads them does not know it.
   */
  subscribe(input: Subscription) {
    const { device, now } = input;
    return this.prisma.$transaction(async (tx) => {
      const known = await tx.pushSubscription.findUnique({
        where: { endpoint: device.endpoint },
        select: { userId: true, appHost: true },
      });
      const shared = device.appHost || known?.appHost === true;
      const newOwner = known !== null && known.userId !== device.userId;
      if (shared && known && (newOwner || !known.appHost)) {
        await removeDevicesWhere(tx, { endpoint: device.endpoint });
      }
      const saved = await tx.pushSubscription.upsert({
        where: { endpoint: device.endpoint },
        create: { ...device, appHost: shared, createdAt: now },
        update: {
          userId: device.userId,
          p256dh: device.p256dh,
          auth: device.auth,
          ...(shared ? {} : { originApp: device.originApp }),
          locale: device.locale,
        },
      });
      const keep = await tx.pushSubscription.findMany({
        where: { userId: device.userId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: MAX_PUSH_DEVICES,
        select: { id: true },
      });
      await removeDevicesWhere(tx, {
        userId: device.userId,
        id: { notIn: keep.map((row) => row.id) },
      });
      await tx.notificationAppSetting.upsert({
        where: { userId_app: { userId: device.userId, app: device.originApp } },
        create: { userId: device.userId, app: device.originApp, pushOn: true },
        update: { pushOn: true },
      });
      for (const kind of input.enableKinds) {
        await tx.notificationPreference.upsert({
          where: {
            userId_app_kind: { userId: device.userId, app: device.originApp, kind },
          },
          create: { userId: device.userId, app: device.originApp, kind, push: true },
          update: { push: true },
        });
      }
      if (input.timeZone) {
        await tx.notificationSettings.upsert({
          where: { userId: device.userId },
          create: { userId: device.userId, timeZone: input.timeZone },
          update: { timeZone: input.timeZone },
        });
      }
      // The old structures, until the contract step: the device and the one switch it carries.
      if (!saved.appHost && keep.some((row) => row.id === saved.id)) {
        await writeBack(tx, device, now);
      }
      if (input.enableKinds.includes('PEAK_TIME')) await writeBackPeak(tx, device.userId, true);
      return saved;
    });
  }

  /** A device the caller removes by its endpoint (a push service's 404 or 410 passes none). */
  removeByEndpoint(endpoint: string, userId?: string): Promise<number> {
    return this.prisma.$transaction((tx) =>
      removeDevicesWhere(tx, userId ? { endpoint, userId } : { endpoint }),
    );
  }

  /**
   * The browser of this endpoint is `userId`'s now: another account's device with it goes. False,
   * and nothing is touched, when the device is their own.
   */
  releaseFromOthers(userId: string, endpoint: string): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const own = await tx.pushSubscription.count({ where: { endpoint, userId } });
      if (own > 0) return false;
      await removeDevicesWhere(tx, { endpoint, userId: { not: userId } });
      return true;
    });
  }

  removeOwned(userId: string, id: string): Promise<number> {
    return this.prisma.$transaction((tx) => removeDevicesWhere(tx, { id, userId }));
  }

  async markAccepted(id: string, now: Date): Promise<void> {
    await this.prisma.pushSubscription.updateMany({ where: { id }, data: { lastAcceptedAt: now } });
  }

  appSetting(userId: string, app: AdultApp) {
    return this.prisma.notificationAppSetting.findUnique({
      where: { userId_app: { userId, app } },
    });
  }
}
