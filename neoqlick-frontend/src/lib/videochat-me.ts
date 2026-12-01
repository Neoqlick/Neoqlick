import type { MeFragmentMap } from './me-fragments';

/**
 * Videochat's "My profile" (design "My profile", version 3): the pages, where the old anchors of
 * `/settings` lead and what is still missing. Pure: the pages, the actions and the tests share it.
 */

/** The sections of "My profile", in the order of the sub-navigation; each is a page of its own. */
export const VIDEOCHAT_ME_SECTIONS = [
  'profile',
  'search',
  'privacy',
  'notifications',
  'verification',
  'blocked',
] as const;
export type VideochatMeSection = (typeof VIDEOCHAT_ME_SECTIONS)[number];

/** A page of "My profile" as a link inside Videochat (the home without a section). */
export function videochatMeHref(section?: VideochatMeSection, anchor?: string): string {
  return `/videochat/me${section ? `/${section}` : ''}${anchor ? `#${anchor}` : ''}`;
}

/** Where the anchors of the old `/settings` page lead (the ids its sections had). */
export const VIDEOCHAT_ME_FRAGMENTS: MeFragmentMap = {
  'videochat-profile': { section: 'profile' },
  'videochat-search': { section: 'search' },
  'videochat-privacy': { section: 'privacy' },
  'videochat-push': { section: 'notifications', anchor: 'videochat-push' },
  'videochat-notifications': { section: 'notifications' },
  'videochat-verification': { section: 'verification' },
  'videochat-blocks': { section: 'blocked' },
  'videochat-blocked': { section: 'blocked' },
};

/** Something my profile misses, and the anchor of Edit profile where it is added. */
export const VIDEOCHAT_GAPS = {
  /** The account's (gender is shared by the three apps): the page links there, not here. */
  gender: undefined,
  interests: 'videochat-interests',
  language: 'videochat-language',
} as const;
export type VideochatGap = keyof typeof VIDEOCHAT_GAPS;

export type VideochatCompleteness = {
  done: number;
  total: number;
  /** What is left, in the order to do it. */
  missing: VideochatGap[];
};

/** How complete my profile is: gender, interests and language. The badge never counts. */
export function videochatCompleteness(input: {
  gender: string | null;
  interests: readonly string[];
  language: string | null;
}): VideochatCompleteness {
  const steps: [VideochatGap, boolean][] = [
    ['gender', Boolean(input.gender)],
    ['interests', input.interests.length > 0],
    ['language', Boolean(input.language)],
  ];
  const missing = steps.filter(([, ok]) => !ok).map(([gap]) => gap);
  return { done: steps.length - missing.length, total: steps.length, missing };
}

/** The age from the birth year only (as the API's: at most one year off), null without a year. */
export function ageFromYear(birthYear: number | null, now: Date = new Date()): number | null {
  return birthYear === null ? null : now.getUTCFullYear() - birthYear;
}

/** The fields a refusal of `PATCH /videochat/profile` can be about, and the key of its words. */
export const VIDEOCHAT_FIELD_TEXT = {
  interests: 'interests',
  seeking: 'seeking',
  language: 'language',
  sameCountryOnly: 'sameCountryOnly',
  sameLanguageOnly: 'sameLanguageOnly',
  showName: 'showName',
} as const;
