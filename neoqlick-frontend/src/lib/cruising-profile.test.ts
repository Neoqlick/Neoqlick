import { describe, expect, it } from 'vitest';
import {
  initials,
  ME_FRAGMENTS,
  ME_SECTIONS,
  meHref,
  meSections,
  offersVerification,
  PROFILE_GAPS,
  profileCompleteness,
} from './cruising-profile';
import { meFragmentTarget, meFragmentUrl } from './me-fragments';

const full = { bio: 'Quiet evenings', country: 'ES', lookingFor: ['CHAT'] };

describe("Cruising's profile pages", () => {
  it('makes initials from the nickname', () => {
    expect(initials('pier_fan')).toBe('PF');
    expect(initials('ana')).toBe('AN');
    expect(initials('ana_x1')).toBe('AX');
    expect(initials('bob2go')).toBe('BG');
    expect(initials('x')).toBe('X');
    expect(initials('___')).toBe('__');
  });

  it('shows every section of /me with a nickname, and those that need none without', () => {
    expect(meSections(true)).toEqual([...ME_SECTIONS]);
    expect(meSections(false)).toEqual(['profile', 'notifications', 'safety', 'privacy']);
  });

  it('links every gap to a section of /me, except the account’s own facts', () => {
    for (const [gap, section] of Object.entries(PROFILE_GAPS)) {
      if (section !== 'account') expect(ME_SECTIONS, gap).toContain(section);
    }
    // The username and the country are the account's, shared with Swipe and Videochat.
    expect(PROFILE_GAPS.nickname).toBe('account');
    expect(PROFILE_GAPS.country).toBe('account');
    expect(Object.keys(PROFILE_GAPS)).not.toContain('verification');
  });

  it('gives each section a page of its own and the overview the bare path', () => {
    expect(meHref()).toBe('/cruising/me');
    expect(meHref('safety')).toBe('/cruising/me/safety');
    expect(meHref('safety', 'safety-contacts')).toBe('/cruising/me/safety#safety-contacts');
    expect(meHref('media', 'me-media')).toBe('/cruising/me/media#me-media');
  });

  describe('the anchors of the old single page', () => {
    const none = () => false;
    const target = (
      hash: string,
      onPage: (id: string) => boolean,
      available: readonly string[] = ME_SECTIONS,
    ) => meFragmentTarget(ME_FRAGMENTS, hash, onPage, available);
    const url = (
      place: { pathname: string; hash: string },
      onPage: (id: string) => boolean,
      available: readonly string[] = ME_SECTIONS,
    ) => meFragmentUrl(ME_FRAGMENTS, place, onPage, available);

    it('sends each to the page of its content', () => {
      expect(target('#timer', none)).toBe('/safety#timer');
      expect(target('#health', none)).toBe('/privacy#health');
      expect(target('#me-media', none)).toBe('/media#me-media');
      expect(target('#safety-contacts', none)).toBe('/safety#safety-contacts');
      expect(target('#me-favorites', none)).toBe('/notifications#me-favorites');
      expect(target('#me-visits', none)).toBe('/notifications#me-visits');
      expect(target('#me-verification', none)).toBe('/verification#me-verification');
      expect(target('#photos', none)).toBe('/media');
      expect(target('#privacy', none)).toBe('/privacy');
      // The ids of the safety and health panels' headings, which people bookmarked.
      expect(target('#me-health', none)).toBe('/privacy#me-health');
      expect(target('#me-contacts', none)).toBe('/safety#me-contacts');
    });

    it('leads the old list of gaps to the overview’s own, and stays when it has none', () => {
      expect(target('#me-missing', none)).toBe('#me-complete');
      expect(url({ pathname: '/es/me', hash: '#me-missing' }, none)).toBe('/es/me#me-complete');
      // Once there, the element exists: the redirect does not go round again.
      expect(target('#me-complete', (id) => id === 'me-complete')).toBeNull();
      expect(target('#me-complete', none)).toBeNull();
    });

    it('keeps people where they are when the page has the element (a running timer)', () => {
      expect(target('#timer', (id) => id === 'timer')).toBeNull();
    });

    it('ignores empty, unknown and inherited names', () => {
      for (const hash of ['', '#', '#nothing', '#constructor', '#__proto__', '#%E0%A4%A']) {
        expect(target(hash, none)).toBeNull();
      }
    });

    it('moves the browser from the overview to the section, on any host', () => {
      expect(url({ pathname: '/es/me', hash: '#health' }, none)).toBe('/es/me/privacy#health');
      expect(url({ pathname: '/es/cruising/me/', hash: '#me-media' }, none)).toBe(
        '/es/cruising/me/media#me-media',
      );
      expect(url({ pathname: '/es/me', hash: '#timer' }, (id) => id === 'timer')).toBeNull();
      expect(url({ pathname: '/es/me', hash: '' }, none)).toBeNull();
    });

    it('stays when the section is not open to the member (no username), or it would loop', () => {
      const open = ['profile', 'notifications', 'safety', 'privacy'] as const;
      for (const hash of [
        '#me-media',
        '#me-album',
        '#photos',
        '#me-verification',
        '#verification',
      ]) {
        expect(target(hash, none, open)).toBeNull();
        expect(url({ pathname: '/es/me', hash }, none, open)).toBeNull();
      }
      expect(target('#health', none, open)).toBe('/privacy#health');
    });

    it('only leads to sections that exist', () => {
      for (const { section } of Object.values(ME_FRAGMENTS)) {
        // An empty section is the overview itself.
        expect(['', ...ME_SECTIONS]).toContain(section);
      }
    });
  });

  it('counts a member without a Cruising name yet (no profile at all) as missing everything', () => {
    expect(profileCompleteness({ hasPhoto: false, profile: null })).toEqual({
      done: 0,
      total: 5,
      percent: 0,
      missing: ['nickname', 'photo', 'bio', 'lookingFor', 'country'],
    });
    expect(profileCompleteness({ hasPhoto: true, profile: full }).missing).toEqual([]);
  });

  it('counts a complete profile', () => {
    expect(profileCompleteness({ profile: full, hasPhoto: true })).toEqual({
      done: 5,
      total: 5,
      percent: 100,
      missing: [],
    });
  });

  it('lists what is missing, in order', () => {
    expect(
      profileCompleteness({
        profile: { bio: '  ', country: null, lookingFor: [] },
        hasPhoto: false,
      }),
    ).toEqual({
      done: 1,
      total: 5,
      percent: 20,
      missing: ['photo', 'bio', 'lookingFor', 'country'],
    });
  });

  it('never counts the Verified badge: it is optional', () => {
    // The input has no verification at all, and a full profile is 100 % without a badge.
    const result = profileCompleteness({ profile: full, hasPhoto: true });
    expect(result.percent).toBe(100);
    expect(result.missing).not.toContain('verification');
  });

  it('starts with the nickname when there is no profile yet', () => {
    const result = profileCompleteness({ profile: null, hasPhoto: false });
    expect(result.done).toBe(0);
    expect(result.missing[0]).toBe('nickname');
  });
});

describe('the Verified badge, offered apart', () => {
  it('is offered to someone with no badge and nothing waiting for review', () => {
    expect(offersVerification({ verified: false, status: 'NONE' })).toBe(true);
    expect(offersVerification({ verified: false, status: 'REJECTED' })).toBe(true);
  });

  it('is not offered with a badge or a pending request', () => {
    expect(offersVerification({ verified: true, status: 'APPROVED' })).toBe(false);
    expect(offersVerification({ verified: false, status: 'PENDING' })).toBe(false);
  });
});
