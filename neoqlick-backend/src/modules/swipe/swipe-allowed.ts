import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { SwipeProfile } from '../../generated/prisma/client.js';
import { SWIPE_TERMS_VERSION } from './swipe.schemas.js';

/** Suspended right now: a timed suspension that ended no longer counts. */
export function isSuspended(
  profile: Pick<SwipeProfile, 'suspendedAt' | 'suspendedUntil'> | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!profile?.suspendedAt) return false;
  return !profile.suspendedUntil || profile.suspendedUntil > now;
}

/**
 * A person who may use Swipe now (architecture 6.2.1.4): entered with the current terms (409) and
 * not suspended (403). The one function behind `allowedProfile` and Flash's publishing.
 */
export function assertAllowedProfile(profile: SwipeProfile | null, now: Date): SwipeProfile {
  if (!profile || profile.termsVersion !== SWIPE_TERMS_VERSION) {
    throw new ConflictException('Confirm your age and accept the rules first');
  }
  if (isSuspended(profile, now)) throw new ForbiddenException('Your account is suspended');
  return profile;
}
