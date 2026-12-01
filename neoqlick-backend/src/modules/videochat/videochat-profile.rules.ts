import type { VideochatProfile } from '../../generated/prisma/client.js';
import type { VideochatSettingsPatch } from './videochat.schemas.js';

/** The part of the stored row the rules between fields read. */
export type PatchableSettings = Pick<
  VideochatProfile,
  | 'nickname'
  | 'seeking'
  | 'interests'
  | 'country'
  | 'language'
  | 'sameCountryOnly'
  | 'sameLanguageOnly'
  | 'peakAlerts'
>;

/** What one section may write; only what differs from the stored row (6.1). */
export type SettingsPatchData = Partial<PatchableSettings>;

export type SettingsPatchPlan =
  | { problem: { path: string; message: string } }
  /** `showName` asked for the username and the account has none. */
  | { noUsername: true }
  | { data: SettingsPatchData };

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((item, index) => item === b[index]);

/**
 * `PATCH /videochat/profile` (6.1): the rules between fields, checked against the **stored** row
 * (read under its lock) and the username read under the lock of `users`, and the write reduced to
 * what changes. Absent is unchanged; a request that changes nothing writes nothing.
 */
export function planSettingsPatch(
  current: PatchableSettings,
  input: VideochatSettingsPatch,
  username: string | null,
): SettingsPatchPlan {
  if (input.sameCountryOnly === true && current.country === null) {
    return {
      problem: { path: 'sameCountryOnly', message: 'Choose your country in your account first' },
    };
  }
  const language = input.language === undefined ? current.language : input.language;
  if (input.sameLanguageOnly === true && language === null) {
    return { problem: { path: 'sameLanguageOnly', message: 'Choose a language first' } };
  }
  // Without a language "only my language" would never match: clearing it turns it off. What was
  // stored before is left alone by a body that does not speak of it.
  const sameLanguageOnly =
    input.language === null ? false : (input.sameLanguageOnly ?? current.sameLanguageOnly);
  if (input.showName === true && username === null) return { noUsername: true };
  const nickname = input.showName === undefined ? undefined : input.showName ? username : null;
  const data: SettingsPatchData = {};
  if (input.seeking !== undefined && !sameList(input.seeking, current.seeking)) {
    data.seeking = input.seeking;
  }
  if (input.interests !== undefined && !sameList(input.interests, current.interests)) {
    data.interests = input.interests;
  }
  if (language !== current.language) data.language = language;
  if (input.sameCountryOnly !== undefined && input.sameCountryOnly !== current.sameCountryOnly) {
    data.sameCountryOnly = input.sameCountryOnly;
  }
  if (sameLanguageOnly !== current.sameLanguageOnly) data.sameLanguageOnly = sameLanguageOnly;
  if (nickname !== undefined && nickname !== current.nickname) data.nickname = nickname;
  if (input.peakAlerts !== undefined && input.peakAlerts !== current.peakAlerts) {
    data.peakAlerts = input.peakAlerts;
  }
  return { data };
}
