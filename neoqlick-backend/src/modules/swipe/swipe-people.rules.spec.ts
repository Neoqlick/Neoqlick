import { describe, expect, it } from 'vitest';
import {
  canVoteOn,
  lovesYouOn,
  missesToday,
  personShown,
  showsAgeAndCountry,
  termsAtLeast,
  type PersonFacts,
} from './swipe-people.rules.js';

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
  termsVersion: '2026-12-01.2',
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
    myVote: null,
    matched: false,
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

describe('blocking is not looking', () => {
  it('somebody I reported can be blocked; whoever reported me cannot', () => {
    expect(personShown(facts({ iReported: true }), ME, NOW, true)).toBe('page');
    expect(personShown(facts({ iReported: true }), ME, NOW, false)).toBeNull();
    expect(personShown(facts({ theyReported: true }), ME, NOW, true)).toBeNull();
  });
});

describe('canVoteOn (a vote from the page would be recorded)', () => {
  const row = { like: false, returnsAt: null, reportedAt: null, matchedAt: null };

  it('a page with no row of mine, or a pass that came back', () => {
    expect(canVoteOn(facts(), 'page', NOW)).toBe(true);
    const back = { ...row, returnsAt: new Date(NOW.getTime() - 1000) };
    expect(canVoteOn(facts({ myVote: back }), 'page', NOW)).toBe(true);
  });

  it('not for my page, a match, or a row that counts', () => {
    expect(canVoteOn(facts(), 'mine', NOW)).toBe(false);
    expect(canVoteOn(facts(), 'match', NOW)).toBe(false);
    const counts = [
      { ...row, like: true },
      { ...row, returnsAt: new Date(NOW.getTime() + 1000) },
      { ...row, returnsAt: null },
      { ...row, reportedAt: NOW },
      { ...row, returnsAt: new Date(NOW.getTime() - 1000), matchedAt: NOW },
    ];
    for (const myVote of counts) expect(canVoteOn(facts({ myVote }), 'page', NOW)).toBe(false);
  });
});

describe('lovesYouOn', () => {
  it('only on a page, and not once they matched', () => {
    expect(lovesYouOn(facts({ loves: true }), 'page')).toBe(true);
    expect(lovesYouOn(facts({ loves: true, matched: true }), 'page')).toBe(false);
    expect(lovesYouOn(facts({ loves: true }), 'match')).toBe(false);
    expect(lovesYouOn(facts({ loves: true }), 'mine')).toBe(false);
    expect(lovesYouOn(facts({ loves: false }), 'page')).toBe(false);
  });
});

describe('the version that shows age and country', () => {
  it('compares the date, then the number after the dot as a number', () => {
    expect(termsAtLeast('2026-12-01.2', '2026-12-01.2')).toBe(true);
    expect(termsAtLeast('2026-12-01.10', '2026-12-01.2')).toBe(true);
    expect(termsAtLeast('2026-12-02.1', '2026-12-01.2')).toBe(true);
    expect(termsAtLeast('2026-12-01.1', '2026-12-01.2')).toBe(false);
    expect(termsAtLeast('2026-11-30.9', '2026-12-01.2')).toBe(false);
    expect(termsAtLeast('2027-01-01.1', '2026-12-01.2')).toBe(true);
  });

  it('what is no version is older', () => {
    for (const bad of [null, undefined, '', 'old', '2026-12-01', 'v']) {
      expect(termsAtLeast(bad, '2026-12-01.2')).toBe(false);
    }
  });

  it('is shown from the version of its own, not from the current one', () => {
    expect(showsAgeAndCountry('2026-12-01.2')).toBe(true);
    expect(showsAgeAndCountry('2026-12-01.1')).toBe(false);
    expect(showsAgeAndCountry(null)).toBe(false);
  });
});
