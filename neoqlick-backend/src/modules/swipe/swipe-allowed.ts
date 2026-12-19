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
 * A person who may use Swipe now: entered with the current terms (HTTP 409) and
 * not suspended (HTTP 403). The one function behind `allowedProfile` and Flash's publishing.
 */
export function assertAllowedProfile(profile: SwipeProfile | null, now: Date): SwipeProfile {
  if (!profile || profile.termsVersion !== SWIPE_TERMS_VERSION) {
    throw new ConflictException({
      message: 'Confirm your age and accept the rules first',
      code: 'TERMS_NOT_ACCEPTED',
    });
  }
  if (isSuspended(profile, now))
    throw new ForbiddenException({
      message: 'Your account is suspended',
      code: 'ACCOUNT_SUSPENDED',
    });
  return profile;
}
