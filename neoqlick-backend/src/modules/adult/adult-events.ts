import { Injectable } from '@nestjs/common';
import { Subject } from 'rxjs';
import type { AdultApp } from '../../generated/prisma/client.js';

/** Two people now blocked in the three apps. */
export interface AdultBlockedEvent {
  a: string;
  b: string;
  sourceApp: AdultApp;
}

/** The verification of an account was decided or withdrawn. */
export interface AdultVerificationEvent {
  userId: string;
  status: 'APPROVED' | 'REJECTED' | 'WITHDRAWN';
}

/**
 * An account can no longer take part: where (`ALL` the apps, or only `SWIPE`) and why.
 * Sent after the change is committed; the apps with something live in memory (Swipe's Live, the
 * video chat) end what that person hosts and disconnect them.
 */
export interface AdultStandingEvent {
  userId: string;
  scope: 'ALL' | 'SWIPE';
  cause: 'SUSPENDED' | 'DEACTIVATED' | 'DELETED';
}

/**
 * In-process events of the shared safety, sent after the change is committed:
 * the app modules listen to act on what lives in memory or in their own services (the video chat
 * gateway ends a call between two people now blocked or disconnects someone suspended; Cruising
 * writes the decision in its notification centre).
 */
@Injectable()
export class AdultEvents {
  readonly blocked = new Subject<AdultBlockedEvent>();
  readonly suspended = new Subject<string>();
  /** Suspension (shared or Swipe-only), deactivation or deletion: see `AdultStandingEvent`. */
  readonly standing = new Subject<AdultStandingEvent>();
  readonly verification = new Subject<AdultVerificationEvent>();
}
