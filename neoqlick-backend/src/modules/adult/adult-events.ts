import { Injectable } from '@nestjs/common';
import { Subject } from 'rxjs';
import type { AdultApp } from '../../generated/prisma/client.js';

/** Two people now blocked in the three apps. */
export interface AdultBlockedEvent {
  a: string;
  b: string;
  sourceApp: AdultApp;
}

/** A block between two people is being written: it holds the pair's lock and is not committed. */
export interface AdultBlockingEvent {
  a: string;
  b: string;
}

/**
 * A match or a conversation ended (unmatched, or left), by one of its two people. Sent after the
 * change is committed; a call exists only on a living tie, so a call on it ends.
 */
export interface AdultTieEndedEvent {
  app: AdultApp;
  tieId: string;
  /** The person who ended it. */
  by: string;
}

/** The verification of an account was decided or withdrawn. */
export interface AdultVerificationEvent {
  userId: string;
  status: 'APPROVED' | 'REJECTED' | 'WITHDRAWN';
}

/**
 * An account can no longer take part: where (`ALL` the apps, or only `SWIPE` or `CRUISING`) and why.
 * Sent after the change is committed; the apps with something live in memory (Swipe's Live, the
 * video chat) end what that person hosts and disconnect them.
 */
export interface AdultStandingEvent {
  userId: string;
  scope: 'ALL' | 'SWIPE' | 'CRUISING';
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
  /**
   * Sent before the commit, while the block holds the pair's lock: what lives in memory stops
   * making new contact between the two at once, so nothing starts in the gap before `blocked`.
   * Unlike the others it is not sent after a commit. It is never taken back: a block that then
   * fails to commit leaves the two apart in memory until they reconnect, as an unblock does.
   */
  readonly blocking = new Subject<AdultBlockingEvent>();
  readonly suspended = new Subject<string>();
  /** Suspension (shared or Swipe-only), deactivation or deletion: see `AdultStandingEvent`. */
  readonly standing = new Subject<AdultStandingEvent>();
  readonly verification = new Subject<AdultVerificationEvent>();
  /** A match or a conversation was left: see `AdultTieEndedEvent`. */
  readonly tieEnded = new Subject<AdultTieEndedEvent>();

  private readonly beforeDeletion: Array<(userId: string) => Promise<void>> = [];

  /**
   * Work that must finish before an account is deleted (its rows cascade away with it): a call that
   * is running ends first, while its row still exists. Registered by the owner of that work.
   */
  onBeforeDeletion(work: (userId: string) => Promise<void>): void {
    this.beforeDeletion.push(work);
  }

  /** Runs the registered work, one after the other. Each handler never throws. */
  async beforeDeleting(userId: string): Promise<void> {
    for (const work of this.beforeDeletion) await work(userId);
  }
}
