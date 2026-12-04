import { describe, expect, it } from 'vitest';
import { meFragmentTarget } from './me-fragments';
import {
  focusAfterRemoval,
  hasOldMark,
  isActivePhoto,
  isCardFirst,
  photosOfTab,
  seeItHref,
  SWIPE_GAPS,
  SWIPE_ME_FRAGMENTS,
  SWIPE_ME_SECTIONS,
  swipeCompleteness,
  swipeMeHref,
  swipeMeTab,
} from './swipe-me';

const done = { hasPhoto: true, bio: 'Hola', interests: ['music'], gender: 'WOMAN' };

describe('what Swipe’s profile still misses', () => {
  it('has nothing missing when the photo, the sentence, the interests and the gender are there', () => {
    expect(swipeCompleteness(done)).toEqual({ done: 4, total: 4, missing: [] });
  });

  it.each([
    ['photo', { hasPhoto: false }],
    ['bio', { bio: null }],
    ['bio', { bio: '   ' }],
    ['interests', { interests: [] }],
    ['gender', { gender: null }],
  ] as const)('misses %s when %j', (gap, change) => {
    const result = swipeCompleteness({ ...done, ...change });
    expect(result.missing).toEqual([gap]);
    expect(result.done).toBe(3);
  });

  it('lists what is left in the order to do it', () => {
    expect(
      swipeCompleteness({ hasPhoto: false, bio: null, interests: [], gender: null }).missing,
    ).toEqual(['photo', 'bio', 'interests', 'gender']);
  });

  it('leaves the photo step out when the photos could not be read, instead of guessing', () => {
    const result = swipeCompleteness({ ...done, hasPhoto: null });
    expect(result).toEqual({ done: 3, total: 3, missing: [] });
    expect(swipeCompleteness({ ...done, hasPhoto: null, bio: null }).missing).toEqual(['bio']);
  });

  it('never counts the badge: it is offered apart', () => {
    expect(Object.keys(SWIPE_GAPS)).not.toContain('verification');
  });

  it('sends every gap to a section of the profile, the account for the gender', () => {
    for (const [gap, target] of Object.entries(SWIPE_GAPS)) {
      if (gap === 'gender') expect(target.section).toBeUndefined();
      else if (target.section) expect(SWIPE_ME_SECTIONS).toContain(target.section);
    }
  });
});

describe('the address of "See it as others do"', () => {
  it('is the short address of a plain username', () => {
    expect(seeItHref('ana_88')).toBe('/ana_88');
    expect(seeItHref('Ana_88')).toBe('/ana_88');
  });

  it('is none for a username with a dot, which no short address can hold', () => {
    expect(seeItHref('ana.88')).toBeNull();
  });

  it('is none for a name that is a page of the host (reserved)', () => {
    for (const name of ['deck', 'matches', 'photos', 'people', 'me', 'settings']) {
      expect(seeItHref(name), name).toBeNull();
    }
  });

  it('is none without a username', () => {
    expect(seeItHref(null)).toBeNull();
    expect(seeItHref('')).toBeNull();
  });
});

describe('the pages and tabs of "My profile"', () => {
  it('gives the home the bare path and every section a page of its own', () => {
    expect(swipeMeHref()).toBe('/swipe/me');
    expect(swipeMeHref('privacy')).toBe('/swipe/me/privacy');
    expect(swipeMeHref('notifications', 'swipe-push')).toBe('/swipe/me/notifications#swipe-push');
    expect(SWIPE_ME_SECTIONS).toEqual([
      'profile',
      'search',
      'privacy',
      'notifications',
      'verification',
      'blocked',
    ]);
  });

  it('opens the album only when asked, and the public photos otherwise', () => {
    expect(swipeMeTab('album')).toBe('album');
    expect(swipeMeTab(['album', 'photos'])).toBe('album');
    for (const value of [undefined, '', 'photos', 'ALBUM', 'highlights', ['photos', 'album']]) {
      expect(swipeMeTab(value), String(value)).toBe('photos');
    }
  });

  it('tells the photos of a tab apart', () => {
    const list = [
      { id: 'a', status: 'LIVE', inAlbum: false },
      { id: 'b', status: 'LIVE', inAlbum: true },
      { id: 'c', status: 'REJECTED', inAlbum: false },
    ];
    expect(photosOfTab(list, 'photos').map((photo) => photo.id)).toEqual(['a', 'c']);
    expect(photosOfTab(list, 'album').map((photo) => photo.id)).toEqual(['b']);
  });

  it('counts only a photo in review or live against the limits', () => {
    expect(
      ['PENDING', 'LIVE', 'REJECTED', 'HIDDEN'].map((status) => isActivePhoto({ status })),
    ).toEqual([true, true, false, false]);
  });
});

describe('where the focus goes once a photo has left the grid', () => {
  it('goes to the photo that took its place, else the one before, else nowhere', () => {
    expect(focusAfterRemoval(1, 4)).toBe(1);
    expect(focusAfterRemoval(3, 3)).toBe(2);
    expect(focusAfterRemoval(0, 1)).toBe(0);
    expect(focusAfterRemoval(0, 0)).toBeNull();
  });
});

describe('the old anchors of /photos', () => {
  const all = [...SWIPE_ME_SECTIONS];
  const where = (id: string) => meFragmentTarget(SWIPE_ME_FRAGMENTS, `#${id}`, () => false, all);

  it('leads each old section to the page that holds it now', () => {
    expect(where('swipe-album')).toBe('?tab=album#swipe-album');
    expect(where('swipe-push')).toBe('/notifications#swipe-push');
    expect(where('swipe-verification')).toBe('/verification');
    expect(where('swipe-blocks')).toBe('/blocked');
    expect(where('swipe-profile')).toBe('/profile');
  });

  it('only leads to sections that exist', () => {
    for (const target of Object.values(SWIPE_ME_FRAGMENTS)) {
      if (target.section) expect(SWIPE_ME_SECTIONS).toContain(target.section);
    }
  });

  it('keeps the public photos where they are: the home has that id itself', () => {
    expect(
      meFragmentTarget(SWIPE_ME_FRAGMENTS, '#swipe-photos', (id) => id === 'swipe-photos', all),
    ).toBeNull();
    expect(where('swipe-photos')).toBeNull();
  });
});

describe('the old mark', () => {
  const photo = (id: string, extra = {}) => ({
    id,
    status: 'LIVE',
    inAlbum: false,
    watermarked: true,
    createdAt: '2026-11-30T10:00:00.000Z',
    ...extra,
  });

  it('applies only to a live photo whose file carries the mark', () => {
    expect(hasOldMark(photo('a'))).toBe(true);
    expect(hasOldMark(photo('a', { watermarked: false }))).toBe(false);
    expect(hasOldMark({ status: 'LIVE' })).toBe(false);
    for (const status of ['HIDDEN', 'REJECTED', 'PENDING']) {
      expect(hasOldMark(photo('a', { status }))).toBe(false);
    }
  });

  it('knows the first photo of the card: the newest live public one', () => {
    const old = photo('old');
    const newer = photo('new', { createdAt: '2026-12-01T10:00:00.000Z' });
    const hidden = photo('hid', { status: 'HIDDEN', createdAt: '2026-12-03T10:00:00.000Z' });
    const album = photo('alb', { inAlbum: true, createdAt: '2026-12-03T10:00:00.000Z' });
    const all = [old, newer, hidden, album];
    expect(isCardFirst(newer, all)).toBe(true);
    expect(isCardFirst(old, all)).toBe(false);
    expect(isCardFirst(album, all)).toBe(false);
    expect(isCardFirst(hidden, all)).toBe(false);
  });
});
