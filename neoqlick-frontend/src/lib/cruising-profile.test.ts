import { describe, expect, it } from 'vitest';
import {
  initials,
  ME_FRAGMENTS,
  ME_SECTIONS,
  meFragmentTarget,
  meFragmentUrl,
  meHref,
  meSections,
  PROFILE_GAPS,
  profileCompleteness,
} from './cruising-profile';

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

  it('links every gap to a section of /me', () => {
    for (const section of Object.values(PROFILE_GAPS)) expect(ME_SECTIONS).toContain(section);
  });

  it('gives each section a page of its own and the overview the bare path', () => {
    expect(meHref()).toBe('/cruising/me');
    expect(meHref('safety')).toBe('/cruising/me/safety');
    expect(meHref('safety', 'safety-contacts')).toBe('/cruising/me/safety#safety-contacts');
    expect(meHref('media', 'me-media')).toBe('/cruising/me/media#me-media');
  });

  describe('the anchors of the old single page', () => {
    const none = () => false;

    it('sends each to the page of its content', () => {
      expect(meFragmentTarget('#timer', none)).toBe('/safety#timer');
      expect(meFragmentTarget('#health', none)).toBe('/privacy#health');
      expect(meFragmentTarget('#me-media', none)).toBe('/media#me-media');
      expect(meFragmentTarget('#safety-contacts', none)).toBe('/safety#safety-contacts');
      expect(meFragmentTarget('#me-favorites', none)).toBe('/notifications#me-favorites');
      expect(meFragmentTarget('#me-visits', none)).toBe('/notifications#me-visits');
      expect(meFragmentTarget('#me-verification', none)).toBe('/verification#me-verification');
      expect(meFragmentTarget('#photos', none)).toBe('/media');
      expect(meFragmentTarget('#privacy', none)).toBe('/privacy');
    });

    it('keeps people where they are when the page has the element (a running timer)', () => {
      expect(meFragmentTarget('#timer', (id) => id === 'timer')).toBeNull();
    });

    it('ignores empty, unknown and inherited names', () => {
      for (const hash of ['', '#', '#nothing', '#constructor', '#__proto__', '#%E0%A4%A']) {
        expect(meFragmentTarget(hash, none)).toBeNull();
      }
    });

    it('moves the browser from the overview to the section, on any host', () => {
      expect(meFragmentUrl({ pathname: '/es/me', hash: '#health' }, none)).toBe(
        '/es/me/privacy#health',
      );
      expect(meFragmentUrl({ pathname: '/es/cruising/me/', hash: '#me-media' }, none)).toBe(
        '/es/cruising/me/media#me-media',
      );
      expect(
        meFragmentUrl({ pathname: '/es/me', hash: '#timer' }, (id) => id === 'timer'),
      ).toBeNull();
      expect(meFragmentUrl({ pathname: '/es/me', hash: '' }, none)).toBeNull();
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
        expect(meFragmentTarget(hash, none, open)).toBeNull();
        expect(meFragmentUrl({ pathname: '/es/me', hash }, none, open)).toBeNull();
      }
      expect(meFragmentTarget('#health', none, open)).toBe('/privacy#health');
    });

    it('only leads to sections that exist', () => {
      for (const { section } of Object.values(ME_FRAGMENTS)) expect(ME_SECTIONS).toContain(section);
    });
  });

  it('counts a member without a Cruising name yet as missing the username', () => {
    const base = { hasPhoto: true, verification: 'APPROVED', verified: true };
    const profile = { bio: 'x', country: 'ES', lookingFor: ['CHAT'] };
    expect(
      profileCompleteness({ ...base, profile: { ...profile, nickname: null } }).missing,
    ).toEqual(['nickname']);
    expect(
      profileCompleteness({ ...base, profile: { ...profile, nickname: 'neo_q' } }).missing,
    ).toEqual([]);
  });

  it('counts a complete profile', () => {
    expect(
      profileCompleteness({
        profile: full,
        hasPhoto: true,
        verification: 'APPROVED',
        verified: true,
      }),
    ).toEqual({ done: 6, total: 6, percent: 100, missing: [] });
  });

  it('lists what is missing, in order, and counts a pending verification as done', () => {
    expect(
      profileCompleteness({
        profile: { bio: '  ', country: null, lookingFor: [] },
        hasPhoto: false,
        verification: 'PENDING',
        verified: false,
      }),
    ).toEqual({
      done: 2,
      total: 6,
      percent: 33,
      missing: ['photo', 'bio', 'lookingFor', 'country'],
    });
    expect(
      profileCompleteness({
        profile: full,
        hasPhoto: true,
        verification: 'REJECTED',
        verified: false,
      }).missing,
    ).toEqual(['verification']);
  });

  it('starts with the nickname when there is no profile yet', () => {
    const result = profileCompleteness({
      profile: null,
      hasPhoto: false,
      verification: 'NONE',
      verified: false,
    });
    expect(result.done).toBe(0);
    expect(result.missing[0]).toBe('nickname');
  });
});
