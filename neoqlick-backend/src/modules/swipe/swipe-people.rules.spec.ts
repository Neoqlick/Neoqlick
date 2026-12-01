import { describe, expect, it } from 'vitest';
import { missesToday, personShown, type PersonFacts } from './swipe-people.rules.js';

const NOW = new Date('2026-12-01T12:00:00Z');
const ME = 'me';
const photo = { id: 'p', ref: 'R', width: 1, height: 1 };

const profile: NonNullable<NonNullable<PersonFacts['owner']>['profile']> = {
  nickname: 'them',
  gender: null,
  interests: [],
  bio: null,
  birthYear: 1990,
  country: null,
  suspendedAt: null,
  suspendedUntil: null,
};

/** A person who can be seen; each row of the table changes one thing. */
function facts(
  change: Partial<PersonFacts> = {},
  owner: Partial<NonNullable<PersonFacts['owner']>> = {},
): PersonFacts {
  const base: PersonFacts = {
    owner: { id: 'them', isActive: true, verified: false, profile },
    sharedSuspension: false,
    blocked: false,
    matchId: null,
    iReported: false,
    theyReported: false,
    loves: false,
    photos: [photo],
  };
  return { ...base, ...change, owner: change.owner === null ? null : { ...base.owner!, ...owner } };
}

describe('personShown (the table of architecture 6.2)', () => {
  it('a person with a live public photo is a page', () => {
    expect(personShown(facts(), ME, NOW)).toBe('page');
  });

  it('my own account is mine, with no photo and whatever else', () => {
    expect(personShown(facts({ photos: [] }, { id: ME }), ME, NOW)).toBe('mine');
  });

  it('a living match is a match, with or without photos, reported or not', () => {
    expect(personShown(facts({ matchId: 'm' }), ME, NOW)).toBe('match');
    expect(personShown(facts({ matchId: 'm', photos: [] }), ME, NOW)).toBe('match');
    expect(personShown(facts({ matchId: 'm', iReported: true, theyReported: true }), ME, NOW)).toBe(
      'match',
    );
  });

  it.each([
    ['no account', facts({ owner: null })],
    ['never entered', facts({}, { profile: null })],
    ['no nickname', facts({}, { profile: { ...profile, nickname: null } })],
    ['inactive', facts({}, { isActive: false })],
    [
      'suspended for good',
      facts({}, { profile: { ...profile, suspendedAt: NOW, suspendedUntil: null } }),
    ],
    [
      'suspended until later',
      facts(
        {},
        {
          profile: {
            ...profile,
            suspendedAt: NOW,
            suspendedUntil: new Date(NOW.getTime() + 1000),
          },
        },
      ),
    ],
    ['a shared suspension', facts({ sharedSuspension: true })],
    ['blocked either way', facts({ blocked: true })],
    ['blocked, though matched', facts({ blocked: true, matchId: 'm' })],
    ['inactive, though matched', facts({ matchId: 'm' }, { isActive: false })],
    ['no photo and no match', facts({ photos: [] })],
    ['I reported them', facts({ iReported: true })],
    ['they reported me', facts({ theyReported: true })],
  ])('%s: a no', (_label, value) => {
    expect(personShown(value, ME, NOW)).toBeNull();
  });

  it('a suspension that ended no longer hides anyone', () => {
    const over = {
      ...profile,
      suspendedAt: new Date(NOW.getTime() - 2000),
      suspendedUntil: new Date(NOW.getTime() - 1000),
    };
    expect(personShown(facts({}, { profile: over }), ME, NOW)).toBe('page');
  });
});

const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 60 * 60 * 1000);

describe('missesToday (the 20 a day counter)', () => {
  it('counts what is under 24 hours old', () => {
    expect(missesToday(4, hoursAgo(5), NOW)).toEqual({ count: 4, since: hoursAgo(5) });
    expect(missesToday(4, new Date(NOW.getTime() - 24 * 60 * 60 * 1000 + 1), NOW).count).toBe(4);
  });

  it('is nothing from 24 hours on, or without a start', () => {
    expect(missesToday(9, hoursAgo(24), NOW)).toEqual({ count: 0, since: null });
    expect(missesToday(9, hoursAgo(30), NOW)).toEqual({ count: 0, since: null });
    expect(missesToday(null, null, NOW)).toEqual({ count: 0, since: null });
    expect(missesToday(3, null, NOW)).toEqual({ count: 0, since: null });
  });
});
