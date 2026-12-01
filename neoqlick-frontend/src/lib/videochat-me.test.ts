import { describe, expect, it } from 'vitest';
import { PROTECTED_PATH } from './auth/constants';
import { meFragmentUrl } from './me-fragments';
import {
  ageFromYear,
  VIDEOCHAT_ME_FRAGMENTS,
  VIDEOCHAT_ME_SECTIONS,
  videochatCompleteness,
  videochatMeHref,
} from './videochat-me';

describe('Videochat, My profile: the addresses', () => {
  it('has a page per section under /videochat/me', () => {
    expect(videochatMeHref()).toBe('/videochat/me');
    expect(VIDEOCHAT_ME_SECTIONS.map((section) => videochatMeHref(section))).toEqual([
      '/videochat/me/profile',
      '/videochat/me/search',
      '/videochat/me/privacy',
      '/videochat/me/notifications',
      '/videochat/me/verification',
      '/videochat/me/blocked',
    ]);
    expect(videochatMeHref('profile', 'x')).toBe('/videochat/me/profile#x');
  });

  it('is behind the account, home and sections', () => {
    for (const path of ['/en/videochat/me', '/es/videochat/me/privacy']) {
      expect(PROTECTED_PATH.test(path), path).toBe(true);
    }
    expect(PROTECTED_PATH.test('/en/videochat/menu')).toBe(false);
    expect(PROTECTED_PATH.test('/en/videochat/rules')).toBe(false);
  });

  it('moves every anchor the old page had to the page that holds it now', () => {
    const at = (hash: string) =>
      meFragmentUrl(
        VIDEOCHAT_ME_FRAGMENTS,
        { pathname: '/es/me', hash },
        () => false,
        VIDEOCHAT_ME_SECTIONS,
      );
    expect(at('#videochat-verification')).toBe('/es/me/verification');
    expect(at('#videochat-blocks')).toBe('/es/me/blocked');
    expect(at('#videochat-push')).toBe('/es/me/notifications#videochat-push');
    expect(at('#videochat-privacy')).toBe('/es/me/privacy');
    expect(at('#videochat-search')).toBe('/es/me/search');
    expect(at('#videochat-profile')).toBe('/es/me/profile');
    expect(at('#nope')).toBeNull();
    // Every target is a section that exists.
    for (const { section } of Object.values(VIDEOCHAT_ME_FRAGMENTS)) {
      expect(VIDEOCHAT_ME_SECTIONS as readonly string[]).toContain(section);
    }
  });
});

describe('Videochat, My profile: what is missing', () => {
  it('is gender, interests and language, in that order', () => {
    expect(videochatCompleteness({ gender: null, interests: [], language: null })).toEqual({
      done: 0,
      total: 3,
      missing: ['gender', 'interests', 'language'],
    });
    expect(videochatCompleteness({ gender: 'MAN', interests: ['music'], language: 'es' })).toEqual({
      done: 3,
      total: 3,
      missing: [],
    });
    expect(videochatCompleteness({ gender: 'MAN', interests: [], language: 'es' }).missing).toEqual(
      ['interests'],
    );
  });
});

describe('the age, from the year only', () => {
  it('is the year of today less the year of birth, or null', () => {
    const now = new Date('2026-12-01T00:00:00Z');
    expect(ageFromYear(1990, now)).toBe(36);
    expect(ageFromYear(null, now)).toBeNull();
  });
});
