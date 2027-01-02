import { describe, expect, it } from 'vitest';
import {
  heartsShownTo,
  joinedLineFor,
  LIVE_REVIEW_HOLDS_MS,
  shouldEndLiveOnReport,
} from './swipe-live.rules.js';
import { liveWsClientMessageSchema, startLiveSchema } from './swipe-live.schemas.js';

const live = { status: 'LIVE', reviewedAt: null };
const NOW = new Date('2026-12-24T20:00:00Z');
const reviewed = (ago: number) => ({ ...live, reviewedAt: new Date(NOW.getTime() - ago) });
const none = { anyDismissed: false, reporterHadDismissed: false, reasonWasDismissed: false };

describe('shouldEndLiveOnReport', () => {
  it('ends at once for MINOR, and for a clean NON_CONSENSUAL', () => {
    expect(shouldEndLiveOnReport(live, 'MINOR', none, NOW)).toBe(true);
    expect(shouldEndLiveOnReport(live, 'NON_CONSENSUAL', none, NOW)).toBe(true);
  });

  it('does not end at once for NON_CONSENSUAL from a reporter with a dismissed report about this host', () => {
    const history = { ...none, reporterHadDismissed: true };
    expect(shouldEndLiveOnReport(live, 'NON_CONSENSUAL', history, NOW)).toBe(false);
    expect(shouldEndLiveOnReport(live, 'MINOR', history, NOW)).toBe(true);
  });

  it('a review holds one hour: a Live has no limit of duration', () => {
    for (const reason of ['MINOR', 'NON_CONSENSUAL'] as const) {
      const before = reviewed(LIVE_REVIEW_HOLDS_MS - 1);
      expect(shouldEndLiveOnReport(before, reason, none, NOW)).toBe(false);
      const after = reviewed(LIVE_REVIEW_HOLDS_MS);
      expect(shouldEndLiveOnReport(after, reason, none, NOW)).toBe(true);
    }
  });

  it('never ends a Live just reviewed or finished, or for another reason', () => {
    expect(shouldEndLiveOnReport({ ...live, reviewedAt: NOW }, 'MINOR', none, NOW)).toBe(false);
    expect(shouldEndLiveOnReport({ ...live, status: 'ENDED' }, 'MINOR', none, NOW)).toBe(false);
    expect(shouldEndLiveOnReport(live, 'OTHER', none, NOW)).toBe(false);
  });
});

describe('heartsShownTo', () => {
  const byUser = new Map([
    ['a', 3],
    ['b', 4],
    ['c', 2],
  ]);

  it('is the total for someone who sent nothing and has no block', () => {
    expect(heartsShownTo(byUser, 9, 'z', undefined)).toBe(9);
  });

  it('takes away the recipient own hearts and those of the people they have a block with', () => {
    expect(heartsShownTo(byUser, 9, 'a', undefined)).toBe(6);
    expect(heartsShownTo(byUser, 9, 'z', new Set(['b', 'nobody']))).toBe(5);
    expect(heartsShownTo(byUser, 9, 'c', new Set(['a', 'b']))).toBe(0);
  });

  it('gives the same answer whichever side of the block set is walked', () => {
    const many = new Set(['q1', 'q2', 'q3', 'q4', 'q5', 'b']);
    expect(heartsShownTo(byUser, 9, 'z', many)).toBe(5);
  });
});

describe('joinedLineFor', () => {
  const people = ['ana', 'luis', 'sam', 'kim', 'joe'].map((nickname) => ({
    userId: nickname,
    nickname,
  }));

  it('names up to three and counts the others', () => {
    expect(joinedLineFor(people.slice(0, 1), 'z', undefined)).toEqual({
      names: ['ana'],
      others: 0,
    });
    expect(joinedLineFor(people, 'z', undefined)).toEqual({
      names: ['ana', 'luis', 'sam'],
      others: 2,
    });
  });

  it('leaves out the recipient and the people with a block, and is null when nobody is left', () => {
    expect(joinedLineFor(people, 'ana', new Set(['luis']))).toEqual({
      names: ['sam', 'kim', 'joe'],
      others: 0,
    });
    expect(joinedLineFor(people.slice(0, 2), 'ana', new Set(['luis']))).toBeNull();
  });
});

const ok = (message: unknown) => liveWsClientMessageSchema.safeParse(message).success;

describe('the start and the socket schemas', () => {
  const consent = { consent: true, ackScreenshots: true };

  it('stores a missing, empty or blank title as an empty string and flattens line breaks', () => {
    expect(startLiveSchema.parse({ ...consent }).title).toBe('');
    expect(startLiveSchema.parse({ ...consent, title: '' }).title).toBe('');
    expect(startLiveSchema.parse({ ...consent, title: '  \n ' }).title).toBe('');
    expect(startLiveSchema.parse({ ...consent, title: ' one\ntwo ' }).title).toBe('one two');
    expect(startLiveSchema.safeParse({ ...consent, title: 'x'.repeat(81) }).success).toBe(false);
  });

  it('accepts the new messages and refuses hearts out of range', () => {
    expect(ok({ type: 'auth', ticket: 'x'.repeat(20), v: 2 })).toBe(true);
    expect(ok({ type: 'hearts', n: 20 })).toBe(true);
    expect(ok({ type: 'hearts', n: 0 })).toBe(false);
    expect(ok({ type: 'hearts', n: 21 })).toBe(false);
    expect(ok({ type: 'pin', commentId: '33333333-3333-4333-8333-333333333333' })).toBe(true);
    expect(ok({ type: 'pin', commentId: 'nope' })).toBe(false);
    expect(ok({ type: 'unpin' })).toBe(true);
    expect(ok({ type: 'comments', on: false })).toBe(true);
    expect(ok({ type: 'comments' })).toBe(false);
  });
});
