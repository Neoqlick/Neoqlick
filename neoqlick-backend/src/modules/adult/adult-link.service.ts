import { ConflictException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service.js';
import type { LinkApp } from '../../generated/prisma/client.js';
import { CruisingRepository } from '../cruising/cruising.repository.js';
import { SwipeRepository } from '../swipe/swipe.repository.js';
import { SWIPE_TERMS_VERSION } from '../swipe/swipe.schemas.js';
import type { AdultAppStore, AppEntry } from './adult-app-store.js';
import { AdultLinkRepository } from './adult-link.repository.js';
import {
  bothOn,
  LINK_APPS,
  LINKS_TEXT_VERSION,
  NO_VIEWER,
  otherLinkApp,
  type AlsoOn,
} from './adult-links.rules.js';
import { AdultRepository } from './adult.repository.js';
import { lockAccounts } from './pair-lock.js';
import { PROFILE_OPENABLE, type ProfileOpenableRegistry } from './profile-openable.js';

export interface AdultLinksView {
  textVersion: string;
  apps: {
    app: LinkApp;
    entered: boolean;
    enabled: boolean;
    enabledAt?: string;
    shown: boolean;
  }[];
}

/** The one 409 of a turn-on that has to wait: suspended, or the terms are not accepted. */
function unavailable(): ConflictException {
  return new ConflictException({
    message: 'Links are unavailable while your account is suspended or on old terms',
    code: 'LINKS_UNAVAILABLE',
  });
}

/**
 * "Also on ...": the person's per-app switches and the row of the other app on a profile page. A
 * link shows only when both of the person's switches are on and the other profile is openable by
 * the viewer; it is computed when a page is read and never stored. Turning a switch on or off
 * writes no event and no log: only the current row exists.
 */
@Injectable()
export class AdultLinkService {
  private readonly stores: Record<LinkApp, AdultAppStore>;

  constructor(
    private readonly repository: AdultLinkRepository,
    private readonly adult: AdultRepository,
    private readonly config: AppConfigService,
    @Inject(PROFILE_OPENABLE) private readonly registry: ProfileOpenableRegistry,
    cruising: CruisingRepository,
    swipe: SwipeRepository,
  ) {
    this.stores = { CRUISING: cruising, SWIPE: swipe };
  }

  private termsOf(app: LinkApp): string {
    return app === 'CRUISING' ? this.config.cruisingTermsVersion : SWIPE_TERMS_VERSION;
  }

  /**
   * The row of the other app for the page of `targetUserId` in `pageApp`, after the page's own
   * access check. Always the same reads in the same order (the target's settings, the other app's
   * `profileOpenableBy`, the other app's name), whatever the state, so the time says nothing about
   * whether links are on, whether the other side is on or whether the other profile exists. On a
   * person's own page the answer is what a stranger would see, so it is a true preview.
   */
  async alsoOn(
    viewerId: string,
    targetUserId: string,
    pageApp: LinkApp,
    now = new Date(),
  ): Promise<AlsoOn[]> {
    const other = otherLinkApp(pageApp);
    const mine = viewerId === targetUserId;
    const viewer = mine ? NO_VIEWER : viewerId;
    const settings = await this.repository.settingsOf(targetUserId);
    const openable = await this.registry.openable(other, viewer, targetUserId, now);
    const names = await this.stores[other].namesOf([targetUserId]);
    // The page itself is open to this viewer (the route checked); for the person's own page that
    // is asked as a stranger would.
    const pageOpen = mine
      ? await this.registry.openable(pageApp, NO_VIEWER, targetUserId, now)
      : true;
    const nickname = names.get(targetUserId);
    const shows =
      bothOn(new Set(settings.map((row) => row.app))) && openable && pageOpen && !!nickname;
    return shows ? [{ app: other, nickname }] : [];
  }

  /** `GET /adult/links`: the person's own switches and whether the link shows now. */
  async view(userId: string, now = new Date()): Promise<AdultLinksView> {
    const settings = await this.repository.settingsOf(userId);
    const entries = {
      CRUISING: await this.stores.CRUISING.entryOf(userId),
      SWIPE: await this.stores.SWIPE.entryOf(userId),
    };
    const enabled = new Map(settings.map((row) => [row.app, row.enabledAt]));
    let shown = false;
    if (bothOn(new Set(enabled.keys()))) {
      // What a stranger would get on each page.
      const [cruising, swipe] = await Promise.all(
        LINK_APPS.map((app) => this.registry.openable(app, NO_VIEWER, userId, now)),
      );
      shown = !!cruising && !!swipe && LINK_APPS.every((app) => !!entries[app]?.name);
    }
    return {
      textVersion: LINKS_TEXT_VERSION,
      apps: LINK_APPS.map((app) => {
        const at = enabled.get(app);
        return {
          app,
          entered: !!entries[app]?.name,
          enabled: at !== undefined,
          ...(at ? { enabledAt: at.toISOString() } : {}),
          shown,
        };
      }),
    };
  }

  /**
   * Turns the switch on, with the version of the text shown. 409 `LINKS_TEXT_CHANGED` for an old
   * text, 409 `NOT_ENTERED` without a profile there, 409 `LINKS_UNAVAILABLE` while suspended (own
   * or shared) or on old terms. The account's row is locked for the write, so a deletion in
   * flight is over first and nothing is written for a gone account.
   */
  async enable(
    userId: string,
    app: LinkApp,
    textVersion: string | undefined,
    now = new Date(),
  ): Promise<void> {
    if (textVersion !== LINKS_TEXT_VERSION) {
      throw new ConflictException({
        message: 'The text changed: read it again',
        code: 'LINKS_TEXT_CHANGED',
      });
    }
    const entry: AppEntry | null = await this.stores[app].entryOf(userId);
    if (!entry?.name) {
      throw new ConflictException({
        message: 'Enter that app and choose your name there first',
        code: 'NOT_ENTERED',
      });
    }
    const suspended = !!entry.suspendedAt && (!entry.suspendedUntil || entry.suspendedUntil > now);
    if (
      entry.termsVersion !== this.termsOf(app) ||
      suspended ||
      (await this.adult.activeSuspension(userId, now))
    ) {
      throw unavailable();
    }
    const written = await this.repository.transaction(async (db) => {
      if (!(await lockAccounts(db, userId, userId))) return false;
      await this.repository.enable(db, userId, app, textVersion, now);
      return true;
    });
    if (!written) throw new UnauthorizedException('Account not available');
  }

  /** Turns the switch off: always allowed (suspended, old terms, not entered), idempotent. */
  disable(userId: string, app: LinkApp): Promise<void> {
    return this.repository.disable(userId, app);
  }
}
