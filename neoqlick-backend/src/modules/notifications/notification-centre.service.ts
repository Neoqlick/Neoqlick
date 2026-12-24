import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { toDbLocale } from '../../common/schemas/common.schemas.js';
import { AppConfigService } from '../../config/app-config.service.js';
import type { AdultApp } from '../../generated/prisma/enums.js';
import { effectiveChoice, kindSpec, kindsOf } from './notification-catalogue.js';
import { NotificationDevicesRepository } from './notification-devices.repository.js';
import { NotificationPreferencesRepository } from './notification-preferences.repository.js';
import { termsVersionOf } from './notification-terms.js';
import {
  DAILY_LIMIT_DEFAULT,
  isValidTimeZone,
  type NotificationData,
} from './notification.rules.js';
import { NotificationsRepository } from './notifications.repository.js';
import type { ListQuery, PreferencesPatch, SubscribeInput } from './notifications.schemas.js';

export interface NotificationView {
  id: string;
  app: AdultApp;
  kind: string;
  /** Ids, counts and flags: never a text, a name or a place. */
  data: NotificationData;
  /** The other person's name in that app, only when they may be named now. */
  actor?: { name: string };
  read: boolean;
  createdAt: string;
}

export interface PreferencesView {
  settings: {
    timeZone: string | null;
    quietEnabled: boolean;
    quietFrom: string;
    quietTo: string;
    dailyLimit: number;
  };
  apps: Record<AdultApp, { pushOn: boolean }>;
  kinds: Array<{
    app: AdultApp;
    kind: string;
    centre: boolean;
    push: boolean;
    mandatory: boolean;
  }>;
}

const encodeCursor = (createdAt: Date, id: string) =>
  Buffer.from(JSON.stringify({ c: createdAt.toISOString(), i: id })).toString('base64url');

function decodeCursor(cursor: string): { createdAt: Date; id: string } {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      c?: unknown;
      i?: unknown;
    };
    const createdAt = new Date(String(parsed.c));
    if (typeof parsed.i !== 'string' || Number.isNaN(createdAt.getTime())) throw new Error();
    return { createdAt, id: parsed.i };
  } catch {
    throw new BadRequestException('Invalid cursor');
  }
}

/** A person's view of the centre: the list, the counts, the preferences and the devices. */
@Injectable()
export class NotificationCentreService {
  constructor(
    private readonly repository: NotificationsRepository,
    private readonly devices: NotificationDevicesRepository,
    private readonly preferences: NotificationPreferencesRepository,
    private readonly config: AppConfigService,
  ) {}

  // ---- The list and the counts ------------------------------------------------------------------

  async list(
    userId: string,
    query: ListQuery,
    now = new Date(),
  ): Promise<{ items: NotificationView[]; nextCursor: string | null }> {
    const rows = await this.repository.list(userId, {
      app: query.app,
      unread: query.unread,
      before: query.cursor ? decodeCursor(query.cursor) : undefined,
      take: query.limit + 1,
      now,
    });
    const page = rows.slice(0, query.limit);
    const names = new Map<string, string>();
    for (const app of ['CRUISING', 'SWIPE', 'VIDEOCHAT'] as const) {
      const ids = [
        ...new Set(page.flatMap((row) => (row.app === app && row.actorId ? [row.actorId] : []))),
      ];
      if (ids.length === 0) continue;
      // The names are the app's own: a person suspended there sees entries, not who.
      if ((await this.repository.standing(userId, app, now))?.suspended) continue;
      for (const [id, name] of await this.repository.actorNames(userId, app, ids, now)) {
        names.set(`${app}:${id}`, name);
      }
    }
    const items = page.map((row): NotificationView => {
      const name = row.actorId ? names.get(`${row.app}:${row.actorId}`) : undefined;
      return {
        id: row.id,
        app: row.app,
        kind: row.kind,
        data: (row.data ?? {}) as NotificationData,
        ...(name ? { actor: { name } } : {}),
        read: row.readAt !== null,
        createdAt: row.createdAt.toISOString(),
      };
    });
    const last = page.at(-1);
    return {
      items,
      nextCursor: rows.length > query.limit && last ? encodeCursor(last.createdAt, last.id) : null,
    };
  }

  async unread(
    userId: string,
    now = new Date(),
  ): Promise<{ total: number; apps: Record<AdultApp, number> }> {
    const apps = await this.repository.unreadByApp(userId, now);
    return { total: apps.CRUISING + apps.SWIPE + apps.VIDEOCHAT, apps };
  }

  async markRead(userId: string, ids: string[], now = new Date()): Promise<void> {
    await this.repository.markRead(userId, ids, now);
  }

  async markAllRead(userId: string, app: AdultApp | undefined, now = new Date()): Promise<void> {
    await this.repository.markAllRead(userId, app, now);
  }

  // ---- Preferences ------------------------------------------------------------------------------

  async preferencesOf(userId: string): Promise<PreferencesView> {
    const [entered, rows, settings, appSettings] = await Promise.all([
      this.repository.enteredApps(userId),
      this.repository.preferencesOf(userId),
      this.repository.settingsOf(userId),
      this.repository.appSettingsOf(userId),
    ]);
    const pushOn = (app: AdultApp) => appSettings.some((row) => row.app === app && row.pushOn);
    return {
      settings: {
        timeZone: settings?.timeZone ?? null,
        quietEnabled: settings?.quietEnabled ?? false,
        quietFrom: settings?.quietFrom ?? '23:00',
        quietTo: settings?.quietTo ?? '08:00',
        dailyLimit: settings?.dailyLimit ?? DAILY_LIMIT_DEFAULT,
      },
      apps: {
        CRUISING: { pushOn: pushOn('CRUISING') },
        SWIPE: { pushOn: pushOn('SWIPE') },
        VIDEOCHAT: { pushOn: pushOn('VIDEOCHAT') },
      },
      kinds: entered.flatMap((app) =>
        kindsOf(app).map((entry) => ({
          app,
          kind: entry.kind,
          ...effectiveChoice(
            entry,
            rows.find((row) => row.app === app && row.kind === entry.kind),
          ),
          mandatory: entry.mandatory,
        })),
      ),
    };
  }

  async patchPreferences(userId: string, input: PreferencesPatch): Promise<PreferencesView> {
    const settings = input.settings;
    if (settings?.quietEnabled === true) {
      const stored = await this.repository.settingsOf(userId);
      if (!settings.timeZone && !stored?.timeZone) {
        throw new BadRequestException('Quiet hours need your time zone');
      }
    }
    const appsOff = (['CRUISING', 'SWIPE', 'VIDEOCHAT'] as const).filter(
      (app) => input.apps?.[app]?.pushOn === false,
    );
    await this.preferences.patch(userId, {
      settings,
      kinds: input.kinds,
      appsOff,
    });
    return this.preferencesOf(userId);
  }

  // ---- Devices ----------------------------------------------------------------------------------

  get publicKey(): string | null {
    return this.config.vapid?.publicKey ?? null;
  }

  /** `appHost` asks for each device's own `appHost` too; without it the shape is the old one. */
  async devicesOf(
    userId: string,
    appHost = false,
  ): Promise<{
    publicKey: string | null;
    devices: { id: string; originApp: AdultApp; appHost?: boolean; createdAt: string }[];
  }> {
    const rows = await this.devices.devicesOf(userId);
    return {
      publicKey: this.publicKey,
      devices: rows.map((row) => ({
        id: row.id,
        originApp: row.originApp,
        ...(appHost ? { appHost: row.appHost } : {}),
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }

  /**
   * Whether this browser's subscription is stored for the caller and `app`. An endpoint that
   * belongs to another account or app is the same `false` as one that is not stored.
   */
  async deviceStored(
    userId: string,
    app: AdultApp,
    endpoint: string,
    appHost = false,
  ): Promise<{ stored: boolean }> {
    return { stored: await this.devices.holdsDevice(userId, app, endpoint, appHost) };
  }

  /**
   * Subscribes a browser of `app`'s host, or of the app host (`appHost`). 409 while push is off on the server or the app's rules
   * are not the current ones; `enableKinds` names only kinds of the app that are off by default.
   */
  async subscribe(
    userId: string,
    app: AdultApp,
    input: Omit<SubscribeInput, 'appHost'> & { appHost?: boolean },
    now = new Date(),
  ): Promise<void> {
    if (!this.config.vapid) throw new ConflictException('Notifications are not available');
    const standing = await this.repository.standing(userId, app, now);
    if (standing?.termsVersion !== termsVersionOf(this.config, app)) {
      throw new ConflictException('Confirm your age and accept the rules first');
    }
    for (const kind of input.enableKinds ?? []) {
      const entry = kindSpec(app, kind);
      if (!entry || entry.pushDefault || !entry.pushable) {
        throw new BadRequestException(`${kind} cannot be turned on here`);
      }
    }
    if (input.timeZone !== undefined && !isValidTimeZone(input.timeZone)) {
      throw new BadRequestException('Not an IANA time zone');
    }
    await this.devices.subscribe({
      device: {
        userId,
        endpoint: input.endpoint,
        p256dh: input.keys.p256dh,
        auth: input.keys.auth,
        originApp: app,
        appHost: input.appHost ?? false,
        locale: toDbLocale(input.locale),
      },
      enableKinds: input.enableKinds ?? [],
      timeZone: input.timeZone,
      now,
    });
  }

  /** Forgets the caller's device with this endpoint (an unknown one is fine). */
  async unsubscribe(userId: string, endpoint: string): Promise<void> {
    await this.devices.removeByEndpoint(endpoint, userId);
  }

  /**
   * A browser that changed account without the last one signing out. `released: true` says only that
   * the subscription is not the caller's, whoever's it was, so the browser can drop it.
   */
  async releaseDevice(userId: string, endpoint: string): Promise<{ released: boolean }> {
    return { released: await this.devices.releaseFromOthers(userId, endpoint) };
  }

  async removeDevice(userId: string, id: string): Promise<void> {
    await this.devices.removeOwned(userId, id);
  }
}
