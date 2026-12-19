import { describe, expect, it } from 'vitest';
import { coarseReason, planEvents } from './calls-plan.js';
import { decideTransition, type CallEvent, type CallRole, type CallRow } from './calls.rules.js';

const T0 = new Date('2026-12-18T10:00:00.000Z');
const at = (s: number) => new Date(T0.getTime() + s * 1000);
const ringing = (over: Partial<CallRow> = {}): CallRow => ({
  state: 'RINGING',
  endReason: null,
  callerId: 'a',
  calleeId: 'b',
  createdAt: T0,
  ringExpiresAt: at(30),
  answeredAt: null,
  endedAt: null,
  callerClosedAt: null,
  expiresAt: at(86400),
  ...over,
});
const plan = (call: CallRow, event: CallEvent, by: CallRole | null, when = 5) =>
  planEvents(
    decideTransition(call, event, by, at(when), { blocker: null, outOfStanding: null }),
    event,
  );

describe('which pages are told what', () => {
  it('maps the true reasons to four coarse ones, never blocked, suspended or declined', () => {
    expect(coarseReason('CANCELLED')).toBe('cancelled');
    expect(coarseReason('MISSED')).toBe('missed');
    expect(coarseReason('FAILED')).toBe('failed');
    for (const reason of ['HANGUP', 'DROPPED', 'LIMIT', 'BLOCKED', 'SUSPENDED'] as const) {
      expect(coarseReason(reason)).toBe('ended');
    }
  });

  it('tells the caller of an accept, and stops the callee other pages ringing', () => {
    expect(plan(ringing(), { type: 'ACCEPT' }, 'CALLEE')).toEqual([
      { to: 'CALLER', kind: 'accepted' },
      { to: 'CALLEE', kind: 'ended', reason: 'ended' },
    ]);
  });

  it('tells a decline to the callee only, so the caller learns nothing', () => {
    expect(plan(ringing(), { type: 'DECLINE' }, 'CALLEE')).toEqual([
      { to: 'CALLEE', kind: 'ended', reason: 'ended' },
    ]);
  });

  it('tells a cancel and a timeout to both, and the hidden kinds to the caller alone', () => {
    expect(plan(ringing(), { type: 'CANCEL' }, 'CALLER')).toEqual([
      { to: 'CALLER', kind: 'ended', reason: 'cancelled' },
      { to: 'CALLEE', kind: 'ended', reason: 'cancelled' },
    ]);
    const declined = ringing({ state: 'ENDED', endReason: 'DECLINED', endedAt: at(5) });
    expect(plan(declined, { type: 'TIMEOUT' }, null, 31)).toEqual([
      { to: 'CALLER', kind: 'ended', reason: 'missed' },
    ]);
    const notRung = ringing({ state: 'ENDED', endReason: 'NOT_RUNG', endedAt: at(0) });
    expect(plan(notRung, { type: 'CANCEL' }, 'CALLER')).toEqual([
      { to: 'CALLER', kind: 'ended', reason: 'cancelled' },
    ]);
  });

  it('tells a block and a suspension of a running call as the same generic end, to both', () => {
    const events: CallEvent[] = [
      { type: 'BLOCK', blocker: 'CALLER' },
      { type: 'BLOCK', blocker: 'CALLEE' },
      { type: 'STANDING', who: 'CALLER' },
      { type: 'STANDING', who: 'CALLEE' },
    ];
    for (const event of events) {
      expect(plan(ringing({ state: 'ACTIVE', answeredAt: at(2) }), event, null)).toEqual([
        { to: 'CALLER', kind: 'ended', reason: 'ended' },
        { to: 'CALLEE', kind: 'ended', reason: 'ended' },
      ]);
    }
  });

  it('tells a block or suspension by the callee during the ring to the callee only, as a decline is', () => {
    for (const event of [
      { type: 'BLOCK', blocker: 'CALLEE' },
      { type: 'STANDING', who: 'CALLEE' },
    ] as const) {
      expect(plan(ringing(), event, null)).toEqual([
        { to: 'CALLEE', kind: 'ended', reason: 'ended' },
      ]);
      // Nothing changes for the caller of a call already ended silently, until the timer.
      const declined = ringing({ state: 'ENDED', endReason: 'DECLINED', endedAt: at(5) });
      expect(plan(declined, event, null)).toEqual([]);
    }
  });

  it('tells a block or suspension by the caller during the ring as a cancel to the callee, and ends their own screen', () => {
    for (const event of [
      { type: 'BLOCK', blocker: 'CALLER' },
      { type: 'STANDING', who: 'CALLER' },
    ] as const) {
      expect(plan(ringing(), event, null)).toEqual([
        { to: 'CALLER', kind: 'ended', reason: 'ended' },
        { to: 'CALLEE', kind: 'ended', reason: 'cancelled' },
      ]);
      const declined = ringing({ state: 'ENDED', endReason: 'DECLINED', endedAt: at(5) });
      expect(plan(declined, event, null)).toEqual([
        { to: 'CALLER', kind: 'ended', reason: 'ended' },
      ]);
    }
  });

  it('tells the end of a room by whether both had joined', () => {
    expect(
      plan(
        ringing({ state: 'ACTIVE', answeredAt: at(2) }),
        { type: 'ROOM_FINISHED', joined: 1 },
        null,
      ),
    ).toEqual([
      { to: 'CALLER', kind: 'ended', reason: 'failed' },
      { to: 'CALLEE', kind: 'ended', reason: 'failed' },
    ]);
    expect(
      plan(
        ringing({ state: 'ACTIVE', answeredAt: at(2) }),
        { type: 'ROOM_FINISHED', joined: 2 },
        null,
      ),
    ).toEqual([
      { to: 'CALLER', kind: 'ended', reason: 'ended' },
      { to: 'CALLEE', kind: 'ended', reason: 'ended' },
    ]);
  });

  it('tells nothing for a call that did not change', () => {
    expect(
      plan(
        ringing({ state: 'ENDED', endReason: 'HANGUP', endedAt: at(3) }),
        { type: 'END' },
        'CALLER',
      ),
    ).toEqual([]);
  });
});
