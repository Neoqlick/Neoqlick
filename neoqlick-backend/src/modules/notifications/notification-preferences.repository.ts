import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import type { AdultApp } from '../../generated/prisma/enums.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { effectiveChoice, kindSpec, type KindSpec } from './notification-catalogue.js';
import { removeDevicesWhere, writeBackPeak } from './notification-devices.repository.js';

type Tx = Prisma.TransactionClient;

export interface KindChange {
  app: AdultApp;
  kind: string;
  centre?: boolean;
  push?: boolean;
}

export interface SettingsChange {
  timeZone?: string;
  quietEnabled?: boolean;
  quietFrom?: string;
  quietTo?: string;
  dailyLimit?: number;
}

export interface PreferencesChange {
  settings?: SettingsChange;
  kinds?: KindChange[];
  /** The apps whose push is turned off (on is only done by subscribing). */
  appsOff?: AdultApp[];
}

/** The kinds behind Cruising's one old switch, `favoriteAlerts`. */
const FAVORITE_KINDS = ['FAVORITE_ACTIVITY', 'MEETUP_PLANNED', 'SAFETY_ALERT'] as const;

/**
 * Writes one kind's two switches. Only a difference from the catalogue's defaults is stored: a
 * row that says what the default says is deleted.
 */
async function writeKind(tx: Tx, userId: string, entry: KindSpec, change: KindChange) {
  const key = { userId_app_kind: { userId, app: entry.app, kind: entry.kind } };
  const row = await tx.notificationPreference.findUnique({ where: key });
  const now = effectiveChoice(entry, row);
  const centre = entry.mandatory ? true : (change.centre ?? now.centre);
  const push = entry.pushable ? (change.push ?? now.push) : false;
  if (centre === true && push === entry.pushDefault) {
    if (row) await tx.notificationPreference.delete({ where: key });
    return;
  }
  await tx.notificationPreference.upsert({
    where: key,
    create: { userId, app: entry.app, kind: entry.kind, centre, push },
    update: { centre, push },
  });
}

/** What the old columns say once these kinds have changed, written back for a revert. */
async function writeBackColumns(tx: Tx, userId: string, kinds: KindChange[]): Promise<void> {
  const touched = (kind: string) => kinds.some((c) => c.app === 'CRUISING' && c.kind === kind);
  if (touched('FAVORITE_ACTIVITY') || touched('MEETUP_PLANNED')) {
    const rows = await tx.notificationPreference.findMany({
      where: { userId, app: 'CRUISING', kind: { in: ['FAVORITE_ACTIVITY', 'MEETUP_PLANNED'] } },
    });
    const on = ['FAVORITE_ACTIVITY', 'MEETUP_PLANNED'].every((kind) => {
      const entry = kindSpec('CRUISING', kind) as KindSpec;
      return effectiveChoice(
        entry,
        rows.find((row) => row.kind === kind),
      ).push;
    });
    const profile = await tx.cruisingProfile.findUnique({
      where: { userId },
      select: { favoriteAlerts: true },
    });
    if (profile && profile.favoriteAlerts !== on) {
      await tx.cruisingProfile.update({ where: { userId }, data: { favoriteAlerts: on } });
    }
  }
  if (kinds.some((c) => c.app === 'VIDEOCHAT' && c.kind === 'PEAK_TIME')) {
    const row = await tx.notificationPreference.findUnique({
      where: { userId_app_kind: { userId, app: 'VIDEOCHAT', kind: 'PEAK_TIME' } },
    });
    await writeBackPeak(
      tx,
      userId,
      effectiveChoice(kindSpec('VIDEOCHAT', 'PEAK_TIME') as KindSpec, row).push,
    );
  }
}

/** A person's preferences: the per-kind rows, the settings and the apps' switches turned off. */
@Injectable()
export class NotificationPreferencesRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Applies a change in one transaction, with the old columns written back. */
  patch(userId: string, change: PreferencesChange): Promise<void> {
    return this.prisma.$transaction(async (tx) => {
      if (change.settings && Object.keys(change.settings).length > 0) {
        await tx.notificationSettings.upsert({
          where: { userId },
          create: { userId, ...change.settings },
          update: change.settings,
        });
      }
      for (const kind of change.kinds ?? []) {
        await writeKind(tx, userId, kindSpec(kind.app, kind.kind) as KindSpec, kind);
      }
      for (const app of change.appsOff ?? []) {
        await tx.notificationAppSetting.upsert({
          where: { userId_app: { userId, app } },
          create: { userId, app, pushOn: false },
          update: { pushOn: false },
        });
        // The app host's device stays: the other apps use it, and `pushOn` already silences this one.
        await removeDevicesWhere(tx, { userId, originApp: app, appHost: false });
      }
      await writeBackColumns(tx, userId, change.kinds ?? []);
    });
  }

  /** The old profile switch of Cruising: the three favourite kinds' push, on or off. */
  setFavoriteAlerts(userId: string, on: boolean): Promise<void> {
    return this.patch(userId, {
      kinds: FAVORITE_KINDS.map((kind) => ({ app: 'CRUISING' as const, kind, push: on })),
    });
  }

  /** The old Videochat switch: the peak time push. */
  setPeakAlerts(userId: string, on: boolean): Promise<void> {
    return this.patch(userId, { kinds: [{ app: 'VIDEOCHAT', kind: 'PEAK_TIME', push: on }] });
  }
}
