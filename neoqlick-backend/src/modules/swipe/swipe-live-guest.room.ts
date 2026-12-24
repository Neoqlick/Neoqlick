import { randomUUID } from 'node:crypto';
import {
  LIVE_GUEST_DECLINE_SILENCE_MS,
  LIVE_GUEST_INVITE_MS,
  LIVE_GUEST_OFFER_MS,
  LIVE_GUEST_ASKS_SHOWN,
} from './swipe-live-guest.rules.js';

export type StageState = 'viewer' | 'asking' | 'invited' | 'offered' | 'guest';

/** What the memory did with a person's request or invitation. */
export type StageAnswer = 'asked' | 'invited' | 'offer' | 'already' | 'silenced';

interface Timed {
  expiresAt: number;
  timer: NodeJS.Timeout;
}

/**
 * The memory of one Live's stage: who asked, who was invited, who holds an offer and who was declined
 * a moment ago. It lives with the room in the process and goes with it: nothing here is stored, and
 * an API restart forgets it, so every page reads `viewer` again.
 *
 * | #  | Case                                                          | Outcome                            |
 * |----|---------------------------------------------------------------|------------------------------------|
 * | M1 | a viewer asks                                                 | one request; it waits until it is  |
 * |    |                                                               | answered, taken back or its person |
 * |    |                                                               | leaves the room                    |
 * | M2 | the same person asks again, or from a second tab              | no second request                  |
 * | M3 | a person who was invited asks (or says "Join")                | an offer, at once                  |
 * | M4 | the host invites a person who asked                           | an offer, at once                  |
 * | M5 | the host invites a person who did not                         | an invitation for 60 s             |
 * | M6 | the host accepts a request                                    | an offer for 2 minutes             |
 * | M7 | the host declines a request                                   | the request goes; the same person's|
 * |    |                                                               | next ask is dropped for 60 s       |
 * | M8 | an invitation or an offer is not used in time                 | it goes, and the person is told    |
 * | M9 | a person leaves the room                                      | their request, invitation and offer|
 * |    |                                                               | go (the silence after a decline    |
 * |    |                                                               | stays)                             |
 * | M10| more than 20 people ask                                       | the host is sent the oldest 20 and |
 * |    |                                                               | how many others wait               |
 *
 * The waits are the machine's and the host's screen's, not limits of use: nobody is limited in how
 * many times they may be a guest.
 */
export class LiveStageMemory {
  private readonly requests = new Map<string, number>();
  private readonly invitations = new Map<string, Timed>();
  private readonly offers = new Map<string, Timed>();
  private readonly silent = new Map<string, number>();
  /** The id the host's page names a person by (`viewerId`): the socket's id, kept for a person with none. */
  private readonly owners = new Map<string, string>();
  private readonly latestId = new Map<string, string>();

  /** `onExpire`: an invitation or an offer ran out; the person is told. */
  constructor(private readonly onExpire: (userId: string) => void) {}

  // ---- Ids ----------------------------------------------------------------------------------------

  /** The person's page-facing id: `socketId` when they have a socket, else the one made before. */
  bind(userId: string, socketId: string): void {
    this.owners.set(socketId, userId);
    this.latestId.set(userId, socketId);
  }

  viewerIdOf(userId: string): string {
    let id = this.latestId.get(userId);
    if (!id) {
      id = randomUUID();
      this.bind(userId, id);
    }
    return id;
  }

  userOf(viewerId: string): string | null {
    return this.owners.get(viewerId) ?? null;
  }

  // ---- Asking and inviting ------------------------------------------------------------------------

  ask(userId: string, now: number): StageAnswer {
    if (this.offers.has(userId)) return 'already';
    if (this.invitations.has(userId)) {
      this.dropInvitation(userId);
      this.makeOffer(userId, now);
      return 'offer';
    }
    if (this.requests.has(userId)) return 'already';
    const until = this.silent.get(userId);
    if (until !== undefined) {
      if (until > now) return 'silenced';
      this.silent.delete(userId);
    }
    this.requests.set(userId, now);
    return 'asked';
  }

  /** The person takes the request back, or says "Not now" to an invitation. */
  unask(userId: string): 'unasked' | 'refused-invitation' | 'none' {
    if (this.requests.delete(userId)) return 'unasked';
    if (this.invitations.has(userId)) {
      this.dropInvitation(userId);
      return 'refused-invitation';
    }
    return 'none';
  }

  invite(userId: string, now: number): StageAnswer {
    if (this.offers.has(userId) || this.invitations.has(userId)) return 'already';
    if (this.requests.delete(userId)) {
      this.makeOffer(userId, now);
      return 'offer';
    }
    this.silent.delete(userId);
    this.invitations.set(userId, this.arm(userId, now + LIVE_GUEST_INVITE_MS, this.invitations));
    return 'invited';
  }

  /** The host accepts a request: an offer. False when there is no request. */
  accept(userId: string, now: number): boolean {
    if (!this.requests.delete(userId)) return false;
    this.makeOffer(userId, now);
    return true;
  }

  /** The host declines a request: it goes and the person is silent for a minute. False when none. */
  decline(userId: string, now: number): boolean {
    if (!this.requests.delete(userId)) return false;
    for (const [id, until] of this.silent) if (until <= now) this.silent.delete(id);
    this.silent.set(userId, now + LIVE_GUEST_DECLINE_SILENCE_MS);
    return true;
  }

  // ---- Offers ---------------------------------------------------------------------------------------

  /** Whether the person holds an offer that has not run out. */
  offerOf(userId: string, now: number): 'live' | 'none' | 'expired' {
    const offer = this.offers.get(userId);
    if (!offer) return 'none';
    return offer.expiresAt > now ? 'live' : 'expired';
  }

  /** The offer is used (or cancelled): it is gone whatever the result. True when there was one. */
  takeOffer(userId: string): boolean {
    const offer = this.offers.get(userId);
    if (!offer) return false;
    clearTimeout(offer.timer);
    this.offers.delete(userId);
    return true;
  }

  /** The person left the room: what they asked for goes (the silence after a decline stays). */
  leave(userId: string): void {
    this.requests.delete(userId);
    this.dropInvitation(userId);
    this.takeOffer(userId);
  }

  // ---- Reading --------------------------------------------------------------------------------------

  stateOf(userId: string, isGuest: boolean): StageState {
    if (isGuest) return 'guest';
    if (this.offers.has(userId)) return 'offered';
    if (this.invitations.has(userId)) return 'invited';
    if (this.requests.has(userId)) return 'asking';
    return 'viewer';
  }

  /** The oldest requests (the host's phone shows 20), how many others wait, and who was invited. */
  asks(): { asks: string[]; more: number; invited: string[] } {
    const all = [...this.requests.keys()];
    return {
      asks: all.slice(0, LIVE_GUEST_ASKS_SHOWN),
      more: Math.max(0, all.length - LIVE_GUEST_ASKS_SHOWN),
      invited: [...this.invitations.keys()],
    };
  }

  hasRequest(userId: string): boolean {
    return this.requests.has(userId);
  }

  /** The room is over: nothing here is kept and no timer is left. */
  clear(): void {
    for (const timed of [...this.invitations.values(), ...this.offers.values()]) {
      clearTimeout(timed.timer);
    }
    this.invitations.clear();
    this.offers.clear();
    this.requests.clear();
    this.silent.clear();
    this.owners.clear();
    this.latestId.clear();
  }

  // ---- Inside ---------------------------------------------------------------------------------------

  private makeOffer(userId: string, now: number): void {
    this.offers.set(userId, this.arm(userId, now + LIVE_GUEST_OFFER_MS, this.offers));
  }

  private dropInvitation(userId: string): void {
    const invitation = this.invitations.get(userId);
    if (!invitation) return;
    clearTimeout(invitation.timer);
    this.invitations.delete(userId);
  }

  /** A timer that removes the entry when it runs out and says so. */
  private arm(userId: string, expiresAt: number, into: Map<string, Timed>): Timed {
    const timer = setTimeout(
      () => {
        into.delete(userId);
        this.onExpire(userId);
      },
      Math.max(0, expiresAt - Date.now()),
    );
    timer.unref();
    return { expiresAt, timer };
  }
}
