import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';

/** The values of a profile that a request wants to write; omitted means unchanged. */
export interface ProfileChanges {
  gender?: string | null;
  country?: string | null;
  birthYear?: number;
  seeking?: readonly string[];
  ageMin?: number;
  ageMax?: number;
  sameCountry?: boolean;
  /** The team's correction of an age: it passes, and ends what the change would make stale. */
  byTeam?: boolean;
}

/**
 * Something that can refuse a change of the profile inside the transaction that writes it
 * (architecture 6.2.1.1, Now rule 10: no probing of filters). It takes its row locks after the
 * account row, in the order `users`, then `swipe_profiles`, then its own rows.
 */
export interface ProfileLock {
  assertUnlocked(
    tx: Prisma.TransactionClient,
    userId: string,
    changes: ProfileChanges,
  ): Promise<void>;
}

/**
 * The profile locks the apps register. The auth module does not import Swipe: Swipe adds its lock
 * here when it starts, and `AccountProfileRepository` asks every one of them, so there is no cycle.
 */
@Injectable()
export class ProfileLocks {
  private readonly locks = new Set<ProfileLock>();

  register(lock: ProfileLock): void {
    this.locks.add(lock);
  }

  async assertUnlocked(
    tx: Prisma.TransactionClient,
    userId: string,
    changes: ProfileChanges,
  ): Promise<void> {
    for (const lock of this.locks) await lock.assertUnlocked(tx, userId, changes);
  }
}
