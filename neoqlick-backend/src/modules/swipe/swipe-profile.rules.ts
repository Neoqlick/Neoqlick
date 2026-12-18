import type { SwipeProfile } from '../../generated/prisma/client.js';
import { MAX_AGE_FILTER, MIN_AGE_FILTER, type SwipeProfilePatch } from './swipe.schemas.js';

/** The part of the stored row the rules between fields read. */
export type PatchableProfile = Pick<
  SwipeProfile,
  | 'bio'
  | 'seeking'
  | 'interests'
  | 'ageMin'
  | 'ageMax'
  | 'sameCountry'
  | 'emailAlerts'
  | 'blurPhotos'
  | 'callsOn'
  | 'keepArchive'
  | 'country'
>;

/** What one section may write; only what differs from the stored row. */
export type ProfilePatchData = Partial<
  Pick<
    SwipeProfile,
    | 'bio'
    | 'seeking'
    | 'interests'
    | 'ageMin'
    | 'ageMax'
    | 'sameCountry'
    | 'emailAlerts'
    | 'blurPhotos'
    | 'callsOn'
    | 'keepArchive'
  >
>;

/** The filters the person ends with: what Now's lock compares with the stored ones. */
export interface ResultingFilters {
  seeking: SwipeProfile['seeking'];
  ageMin: number;
  ageMax: number;
  sameCountry: boolean;
}

export type ProfilePatchPlan =
  | { problem: { path: string; message: string } }
  | { data: ProfilePatchData; filters: ResultingFilters };

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((item, index) => item === b[index]);

/**
 * `PATCH /swipe/profile`: the rules between fields, checked against the **stored** row (read
 * under its lock), and the write reduced to what changes. Absent is unchanged; the same value is
 * not a write, so a request that changes nothing writes nothing (`updated_at` included).
 */
export function planProfilePatch(
  current: PatchableProfile,
  input: SwipeProfilePatch,
): ProfilePatchPlan {
  // Without a country "only my country" would never match: the stored one decides.
  if (input.sameCountry === true && current.country === null) {
    return {
      problem: { path: 'sameCountry', message: 'Choose your country in your account first' },
    };
  }
  const data: ProfilePatchData = {};
  if (input.bio !== undefined && input.bio !== current.bio) data.bio = input.bio;
  if (input.seeking !== undefined && !sameList(input.seeking, current.seeking)) {
    data.seeking = input.seeking;
  }
  if (input.interests !== undefined && !sameList(input.interests, current.interests)) {
    data.interests = input.interests;
  }
  if (input.ageMin !== undefined && input.ageMin !== current.ageMin) data.ageMin = input.ageMin;
  if (input.ageMax !== undefined && input.ageMax !== current.ageMax) data.ageMax = input.ageMax;
  if (input.sameCountry !== undefined && input.sameCountry !== current.sameCountry) {
    data.sameCountry = input.sameCountry;
  }
  if (input.emailAlerts !== undefined && input.emailAlerts !== current.emailAlerts) {
    data.emailAlerts = input.emailAlerts;
  }
  if (input.blurPhotos !== undefined && input.blurPhotos !== current.blurPhotos) {
    data.blurPhotos = input.blurPhotos;
  }
  if (input.callsOn !== undefined && input.callsOn !== current.callsOn) {
    data.callsOn = input.callsOn;
  }
  if (input.keepArchive !== undefined && input.keepArchive !== current.keepArchive) {
    data.keepArchive = input.keepArchive;
  }
  return {
    data,
    filters: {
      seeking: input.seeking ?? current.seeking,
      ageMin: input.ageMin ?? current.ageMin,
      ageMax: input.ageMax ?? current.ageMax,
      sameCountry: input.sameCountry ?? current.sameCountry,
    },
  };
}

/** The deck's birth years for an age range, or undefined for the full range (anyone). */
export function birthYearsFor(
  ageMin: number,
  ageMax: number,
  now: Date,
): { from: number; to: number } | undefined {
  if (ageMin <= MIN_AGE_FILTER && ageMax >= MAX_AGE_FILTER) return undefined;
  const year = now.getUTCFullYear();
  return { from: year - ageMax, to: year - ageMin };
}
