import { describe, expect, it } from 'vitest';
import { profileFacts, swipeProfileHref } from './swipe-profile';

describe('the link to a person on Swipe', () => {
  it('is the short address, in lower case, with no language', () => {
    expect(swipeProfileHref('es', 'Ana_88')).toBe('/ana_88');
    expect(swipeProfileHref('en', 'ana_88')).toBe('/ana_88');
    // The app host has no short addresses.
    expect(swipeProfileHref('es', 'Ana_88', false)).toBe('/es/swipe/people/ana_88');
  });

  it('is the app’s own route, with the language, for a name that is a page of the host', () => {
    for (const name of ['deck', 'matches', 'photos', 'people']) {
      expect(swipeProfileHref('es', name)).toBe(`/es/swipe/people/${name}`);
    }
  });

  it('is the long route too for a name that does not fit the short address', () => {
    expect(swipeProfileHref('en', 'ab')).toBe('/en/swipe/people/ab');
  });
});

describe('the line under a name', () => {
  it('is age, gender and country in that order, and leaves out the empty ones', () => {
    expect(profileFacts({ age: '34', gender: 'Woman', country: 'Spain' })).toEqual([
      '34',
      'Woman',
      'Spain',
    ]);
    expect(profileFacts({ age: null, gender: 'Woman', country: null })).toEqual(['Woman']);
    expect(profileFacts({ age: null, gender: null, country: null })).toEqual([]);
  });
});
