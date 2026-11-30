/** Pure rules of Swipe's social switch (architecture 6.2.1.9). */
import { PLACE_COUNTRIES } from '../../common/countries.js';
import type { SocialFeatureKey } from '../../config/env.schema.js';
import { slugify } from '../cruising/cruising.rules.js';

export const SOCIAL_FEATURES = ['FLASH', 'NOW'] as const;
export type SocialFeature = (typeof SOCIAL_FEATURES)[number];

/** In the order `OFF < TEAM < INVITED < EVERYONE`. */
export const SOCIAL_STAGES = ['OFF', 'TEAM', 'INVITED', 'EVERYONE'] as const;
export type SocialStage = (typeof SOCIAL_STAGES)[number];

/** Whether each feature's moderation, holding, export and deletion have shipped (6.2.1.16). */
export interface SocialReady {
  flash: boolean;
  now: boolean;
}

/** Set to true by the last backend pull request of each feature, and by nothing else. */
export const READY: Readonly<SocialReady> = { flash: false, now: false };

export const SOCIAL_READY = Symbol('SOCIAL_READY');

export const featureKey = (feature: SocialFeature): SocialFeatureKey =>
  feature === 'FLASH' ? 'flash' : 'now';

export function stageRank(stage: SocialStage): number {
  return SOCIAL_STAGES.indexOf(stage);
}

/** The lower of two stages: Now's ceiling over a city's stage. */
export function lowerStage(a: SocialStage, b: SocialStage): SocialStage {
  return stageRank(a) <= stageRank(b) ? a : b;
}

export function higherStage(a: SocialStage, b: SocialStage): SocialStage {
  return stageRank(a) >= stageRank(b) ? a : b;
}

/** Whether a person is let in at a stage: the team at TEAM, plus the invited at INVITED. */
export function stageAllows(
  stage: SocialStage,
  who: { admin: boolean; invited: boolean },
): boolean {
  switch (stage) {
    case 'OFF':
      return false;
    case 'TEAM':
      return who.admin;
    case 'INVITED':
      return who.admin || who.invited;
    case 'EVERYONE':
      return true;
  }
}

/** The stages that need the owner's confirmation in `SWIPE_SOCIAL_LAUNCH_OK`. */
export const needsLaunchOk = (stage: SocialStage): boolean =>
  stage === 'INVITED' || stage === 'EVERYONE';

/** A Now city's id: `<countryCode>-<slug>`, the slug made as Cruising makes its city slugs. */
export function nowCityId(countryCode: string, name: string): string | null {
  const slug = slugify(name, 70);
  return slug ? `${countryCode}-${slug}` : null;
}

export const NOW_COUNTRIES = PLACE_COUNTRIES;

/**
 * Routes that answer for any caller whatever the stage, so nobody is trapped by the switch
 * (6.2.1.9). They never carry the gate; `swipe-social.gate.spec.ts` checks it for every route
 * that exists. `PUT /swipe/profile` is on the list only for a body of nothing but the alert fields.
 */
export const NEVER_OFF = [
  'DELETE /swipe/flashes/:id',
  'GET /swipe/flashes/mine',
  'DELETE /swipe/now',
  'DELETE /swipe/flashes/:id/reaction',
  'GET /swipe/notices',
  'POST /swipe/appeals',
  'POST /swipe/takedown',
  'PUT /swipe/profile',
] as const;
