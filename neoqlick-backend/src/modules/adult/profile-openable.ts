import { Injectable } from '@nestjs/common';
import type { LinkApp } from '../../generated/prisma/client.js';

/** The token of the registry the apps register their `profileOpenableBy` in. */
export const PROFILE_OPENABLE = 'PROFILE_OPENABLE';

/**
 * One app's answer to "could this viewer open that person's profile page here?". Read-only: it
 * records no visit, counts no miss and writes no log, and it never looks at the viewer's own
 * entry in the app (the link goes there and that app asks for its own rules). It is the page's own
 * rule, never a copy of it.
 */
export interface ProfileOpenable {
  readonly app: LinkApp;
  profileOpenableBy(viewerId: string, targetUserId: string, now?: Date): Promise<boolean>;
}

/**
 * `AdultModule` declares the registry; `CruisingModule` and `SwipeModule` register their check on
 * start. The adult module imports no app module, so there is no cycle.
 */
@Injectable()
export class ProfileOpenableRegistry {
  private readonly checks = new Map<LinkApp, ProfileOpenable>();

  register(check: ProfileOpenable): void {
    if (this.checks.has(check.app)) {
      throw new Error(`A profile check is already registered for ${check.app}`);
    }
    this.checks.set(check.app, check);
  }

  /** False for an app that registered nothing: a link never shows without its check. */
  async openable(
    app: LinkApp,
    viewerId: string,
    targetUserId: string,
    now: Date,
  ): Promise<boolean> {
    const check = this.checks.get(app);
    return check ? check.profileOpenableBy(viewerId, targetUserId, now) : false;
  }
}
