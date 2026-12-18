import { describe, expect, it } from 'vitest';
import type { AdultCallEnd } from '../../generated/prisma/client.js';
import {
  CALL_LIMITS,
  buildCallInfo,
  callLengthSeconds,
  callerView,
  calleeView,
  countsAsOpen,
  decideRing,
  decideStart,
  decideTransition,
  isCallApp,
  isLogExpired,
  logExpiresAtOf,
  ringExpiresAtOf,
  callerGate,
  roleOf,
  shownEnd,
  type CallDecision,
  type CallEffects,
  type CallEvent,
  type CallRow,
  type RingFacts,
  type StartFacts,
} from './calls.rules.js';

const CALLER = '11111111-1111-4111-8111-111111111111';
const CALLEE = '22222222-2222-4222-8222-222222222222';
const T0 = new Date('2026-12-18T10:00:00.000Z');
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);

const ringing = (over: Partial<CallRow> = {}): CallRow => ({
  state: 'RINGING',
  endReason: null,
  callerId: CALLER,
  calleeId: CALLEE,
  createdAt: T0,
  ringExpiresAt: at(30),
  answeredAt: null,
  endedAt: null,
  callerClosedAt: null,
  expiresAt: logExpiresAtOf(T0),
  ...over,
});
const active = (over: Partial<CallRow> = {}): CallRow =>
  ringing({ state: 'ACTIVE', answeredAt: at(10), ...over });
const ended = (endReason: CallRow['endReason'], over: Partial<CallRow> = {}): CallRow =>
  ringing({ state: 'ENDED', endReason, endedAt: at(5), ...over });

const eventsOfBoth = (): CallEvent[] => [
  { type: 'BLOCK', blocker: 'CALLER' },
  { type: 'BLOCK', blocker: 'CALLEE' },
  { type: 'STANDING', who: 'CALLER' },
  { type: 'STANDING', who: 'CALLEE' },
];

const NO_EFFECTS: CallEffects = {
  openRoom: false,
  deleteRoom: false,
  revokeIdentities: false,
  deleteIncomingEntry: false,
  writeMissedEntry: false,
  closeStreams: false,
};

function applied(decision: CallDecision) {
  if (decision.outcome !== 'apply') throw new Error(`expected apply, got ${decision.outcome}`);
  return decision;
}

describe('the clocks of a call', () => {
  it('rings 30 seconds and keeps the log 30 days, both from createdAt', () => {
    expect(ringExpiresAtOf(T0).getTime() - T0.getTime()).toBe(30_000);
    expect(logExpiresAtOf(T0).getTime() - T0.getTime()).toBe(30 * 24 * 3600 * 1000);
  });

  it('a row is expired from its expiresAt on, not before', () => {
    const row = { expiresAt: logExpiresAtOf(T0) };
    expect(isLogExpired(row, new Date(row.expiresAt.getTime() - 1))).toBe(false);
    expect(isLogExpired(row, row.expiresAt)).toBe(true);
  });

  it('the length is derived from answeredAt and endedAt, and absent without both', () => {
    expect(callLengthSeconds({ answeredAt: at(10), endedAt: at(70) })).toBe(60);
    expect(callLengthSeconds({ answeredAt: null, endedAt: at(70) })).toBeNull();
    expect(callLengthSeconds({ answeredAt: at(10), endedAt: null })).toBeNull();
  });

  it('only Swipe and Cruising have calls', () => {
    expect(isCallApp('SWIPE')).toBe(true);
    expect(isCallApp('CRUISING')).toBe(true);
    expect(isCallApp('VIDEOCHAT')).toBe(false);
  });

  it('names the side of a person, and nobody else', () => {
    expect(roleOf(ringing(), CALLER)).toBe('CALLER');
    expect(roleOf(ringing(), CALLEE)).toBe('CALLEE');
    expect(roleOf(ringing(), 'x')).toBeNull();
  });
});

describe('the state machine', () => {
  it('T1: the callee accepts in time: ACTIVE, answeredAt, room and seats, the entry goes', () => {
    const decision = applied(decideTransition(ringing(), { type: 'ACCEPT' }, 'CALLEE', at(29.9)));
    expect(decision.patch).toMatchObject({ state: 'ACTIVE', answeredAt: at(29.9), endedAt: null });
    expect(decision.effects).toEqual({
      ...NO_EFFECTS,
      openRoom: true,
      deleteIncomingEntry: true,
    });
  });

  it('T2: accepting or declining from ringExpiresAt on is a conflict, even if no timer ran', () => {
    for (const type of ['ACCEPT', 'DECLINE'] as const) {
      expect(decideTransition(ringing(), { type }, 'CALLEE', at(30)).outcome).toBe('conflict');
      expect(decideTransition(ringing(), { type }, 'CALLEE', at(45)).outcome).toBe('conflict');
    }
  });

  it('T3: the callee declines in time: DECLINED by the callee, the entry goes, no missed entry', () => {
    const decision = applied(decideTransition(ringing(), { type: 'DECLINE' }, 'CALLEE', at(5)));
    expect(decision.patch).toMatchObject({
      state: 'ENDED',
      endReason: 'DECLINED',
      endedBy: 'CALLEE',
      endedAt: at(5),
    });
    expect(decision.effects).toEqual({ ...NO_EFFECTS, deleteIncomingEntry: true });
  });

  it('T4: the caller cancels in time: CANCELLED, the entry goes and a missed entry is written', () => {
    const decision = applied(decideTransition(ringing(), { type: 'CANCEL' }, 'CALLER', at(5)));
    expect(decision.patch).toMatchObject({
      state: 'ENDED',
      endReason: 'CANCELLED',
      endedBy: 'CALLER',
    });
    expect(decision.effects).toEqual({
      ...NO_EFFECTS,
      deleteIncomingEntry: true,
      writeMissedEntry: true,
    });
  });

  it('T5: 30 seconds pass: MISSED by the system, the entry goes and a missed entry is written', () => {
    const decision = applied(decideTransition(ringing(), { type: 'TIMEOUT' }, null, at(30)));
    expect(decision.patch).toMatchObject({
      state: 'ENDED',
      endReason: 'MISSED',
      endedBy: 'SYSTEM',
    });
    expect(decision.effects).toEqual({
      ...NO_EFFECTS,
      deleteIncomingEntry: true,
      writeMissedEntry: true,
    });
  });

  it('T6: the timer before the end of the ring does nothing', () => {
    expect(decideTransition(ringing(), { type: 'TIMEOUT' }, null, at(29)).outcome).toBe('noop');
  });

  it('T7c: the callee blocks during the ring: ended BLOCKED by them, the caller still rings, no missed entry', () => {
    const decision = applied(
      decideTransition(ringing(), { type: 'BLOCK', blocker: 'CALLEE' }, null, at(5)),
    );
    expect(decision.patch).toMatchObject({
      state: 'ENDED',
      endReason: 'BLOCKED',
      endedBy: 'CALLEE',
      callerClosedAt: null,
    });
    expect(decision.actor).toBe('CALLEE');
    expect(decision.effects).toEqual({ ...NO_EFFECTS, deleteIncomingEntry: true });
  });

  it('T7c: the caller blocks during the ring: their own screen ends with it and the callee gets a missed entry as after a cancel', () => {
    const decision = applied(
      decideTransition(ringing(), { type: 'BLOCK', blocker: 'CALLER' }, null, at(5)),
    );
    expect(decision.patch).toMatchObject({
      endReason: 'BLOCKED',
      endedBy: 'CALLER',
      callerClosedAt: at(5),
    });
    expect(decision.actor).toBe('CALLER');
    expect(decision.effects).toEqual({
      ...NO_EFFECTS,
      deleteIncomingEntry: true,
      writeMissedEntry: true,
    });
  });

  it('T7: a block ends a running call for both: room deleted, both identities revoked', () => {
    for (const blocker of ['CALLER', 'CALLEE'] as const) {
      const decision = applied(
        decideTransition(active(), { type: 'BLOCK', blocker }, null, at(60)),
      );
      expect(decision.patch).toMatchObject({
        endReason: 'BLOCKED',
        answeredAt: at(10),
        callerClosedAt: null,
      });
      expect(decision.effects).toEqual({ ...NO_EFFECTS, deleteRoom: true, revokeIdentities: true });
    }
  });

  it('T8: a suspension ends it as SUSPENDED by the system and closes the streams', () => {
    const decision = applied(
      decideTransition(active(), { type: 'STANDING', who: 'CALLEE' }, null, at(60)),
    );
    expect(decision.patch).toMatchObject({ endReason: 'SUSPENDED', endedBy: 'SYSTEM' });
    expect(decision.effects).toEqual({
      ...NO_EFFECTS,
      deleteRoom: true,
      revokeIdentities: true,
      closeStreams: true,
    });
    const whileRinging = applied(
      decideTransition(ringing(), { type: 'STANDING', who: 'CALLEE' }, null, at(5)),
    );
    expect(whileRinging.patch.callerClosedAt).toBeNull();
    expect(whileRinging.effects).toEqual({
      ...NO_EFFECTS,
      deleteIncomingEntry: true,
      closeStreams: true,
    });
    const callerSuspended = applied(
      decideTransition(ringing(), { type: 'STANDING', who: 'CALLER' }, null, at(5)),
    );
    expect(callerSuspended.patch.callerClosedAt).toEqual(at(5));
    expect(callerSuspended.effects.writeMissedEntry).toBe(true);
  });

  it('T7/T8: a block or standing event for a call that has ended changes nothing', () => {
    for (const event of eventsOfBoth()) {
      expect(decideTransition(ended('HANGUP'), event, null, at(60)).outcome).toBe('noop');
      // A never-rung call whose view is closed has nothing left either.
      for (const reason of ['DECLINED', 'NOT_RUNG', 'BLOCKED', 'SUSPENDED'] as const) {
        const closed = ended(reason, { callerClosedAt: at(6) });
        expect(decideTransition(closed, event, null, at(7)).outcome).toBe('noop');
        expect(decideTransition(closed, event, null, at(31)).outcome).toBe('noop');
      }
    }
  });

  it('T7c: a block after the ring is over but before the timer ran is a missed call first, for every kind', () => {
    for (const event of eventsOfBoth()) {
      const rung = applied(decideTransition(ringing(), event, null, at(31)));
      expect(rung.patch).toMatchObject({ endReason: 'MISSED', callerClosedAt: at(31) });
      expect(rung.effects).toMatchObject({ writeMissedEntry: true });
      // The hidden kinds close their view the way the timer does, and tell `missed`.
      for (const reason of ['NOT_RUNG', 'DECLINED', 'BLOCKED', 'SUSPENDED'] as const) {
        expect(decideTransition(ended(reason), event, null, at(31))).toEqual({
          outcome: 'close-caller-view',
          callerClosedAt: at(31),
          notifyCaller: null,
          closeStreams: false,
        });
      }
    }
  });

  it('T7b: a block or a suspension by the caller ends their view of a never-rung call at once; by the callee, nothing changes', () => {
    for (const reason of ['DECLINED', 'NOT_RUNG', 'BLOCKED', 'SUSPENDED'] as const) {
      expect(
        decideTransition(ended(reason), { type: 'BLOCK', blocker: 'CALLER' }, null, at(6)),
      ).toEqual({
        outcome: 'close-caller-view',
        callerClosedAt: at(6),
        notifyCaller: 'ended',
        closeStreams: false,
      });
      expect(
        decideTransition(ended(reason), { type: 'STANDING', who: 'CALLER' }, null, at(6)),
      ).toEqual({
        outcome: 'close-caller-view',
        callerClosedAt: at(6),
        notifyCaller: 'ended',
        closeStreams: true,
      });
      for (const event of [
        { type: 'BLOCK', blocker: 'CALLEE' },
        { type: 'STANDING', who: 'CALLEE' },
      ] as const) {
        expect(decideTransition(ended(reason), event, null, at(6)).outcome).toBe('noop');
      }
    }
  });

  it('T4/T5: a rung call that ends CANCELLED or MISSED closes the caller view in the same change', () => {
    const cancelled = applied(decideTransition(ringing(), { type: 'CANCEL' }, 'CALLER', at(5)));
    expect(cancelled.patch.callerClosedAt).toEqual(at(5));
    const missed = applied(decideTransition(ringing(), { type: 'TIMEOUT' }, null, at(30)));
    expect(missed.patch.callerClosedAt).toEqual(at(30));
    // The other ends leave it alone.
    const declined = applied(decideTransition(ringing(), { type: 'DECLINE' }, 'CALLEE', at(5)));
    expect(declined.patch.callerClosedAt).toBeNull();
  });

  it('T16: an accept finds a block under the lock: the call ends BLOCKED and the accept is refused', () => {
    const decision = applied(
      decideTransition(ringing(), { type: 'ACCEPT' }, 'CALLEE', at(5), {
        blocker: 'CALLEE',
        outOfStanding: null,
      }),
    );
    expect(decision.refused).toBe(true);
    expect(decision.patch).toMatchObject({
      state: 'ENDED',
      endReason: 'BLOCKED',
      endedBy: 'CALLEE',
      callerClosedAt: null,
    });
    expect(decision.patch.answeredAt).toBeNull();
    expect(decision.effects).toEqual({ ...NO_EFFECTS, deleteIncomingEntry: true });
    // A block by the caller ends their screen too, as their own block does.
    const byCaller = applied(
      decideTransition(ringing(), { type: 'ACCEPT' }, 'CALLEE', at(5), {
        blocker: 'CALLER',
        outOfStanding: null,
      }),
    );
    expect(byCaller.patch.callerClosedAt).toEqual(at(5));
  });

  it('T16: an accept finds a standing failure under the lock: SUSPENDED, refused, streams closed', () => {
    const decision = applied(
      decideTransition(ringing(), { type: 'ACCEPT' }, 'CALLEE', at(5), {
        blocker: null,
        outOfStanding: 'CALLEE',
      }),
    );
    expect(decision.refused).toBe(true);
    expect(decision.patch).toMatchObject({ endReason: 'SUSPENDED' });
    expect(decision.effects).toEqual({
      ...NO_EFFECTS,
      deleteIncomingEntry: true,
      closeStreams: true,
    });
    // A block wins over a standing failure, and neither changes an accept that is too late.
    const both = applied(
      decideTransition(ringing(), { type: 'ACCEPT' }, 'CALLEE', at(5), {
        blocker: 'CALLEE',
        outOfStanding: 'CALLEE',
      }),
    );
    expect(both.patch).toMatchObject({ endReason: 'BLOCKED' });
    expect(
      decideTransition(ringing(), { type: 'ACCEPT' }, 'CALLEE', at(31), {
        blocker: 'CALLEE',
        outOfStanding: null,
      }).outcome,
    ).toBe('conflict');
  });

  it('T17: a token for a running call is allowed when nothing is wrong, for either party', () => {
    for (const side of ['CALLER', 'CALLEE'] as const) {
      expect(decideTransition(active(), { type: 'TOKEN' }, side, at(20))).toEqual({
        outcome: 'allow',
      });
    }
  });

  it('T17: a token finds a block or a standing failure under the lock: the call ends, no token', () => {
    const blocked = applied(
      decideTransition(active(), { type: 'TOKEN' }, 'CALLER', at(20), {
        blocker: 'CALLEE',
        outOfStanding: null,
      }),
    );
    expect(blocked.refused).toBe(true);
    expect(blocked.patch).toMatchObject({ endReason: 'BLOCKED', answeredAt: at(10) });
    expect(blocked.effects).toEqual({ ...NO_EFFECTS, deleteRoom: true, revokeIdentities: true });
    const suspended = applied(
      decideTransition(active(), { type: 'TOKEN' }, 'CALLEE', at(20), {
        blocker: null,
        outOfStanding: 'CALLER',
      }),
    );
    expect(suspended.patch).toMatchObject({ endReason: 'SUSPENDED' });
    expect(suspended.effects.closeStreams).toBe(true);
  });

  it('T17: a token is refused for a call that is not running, and for a stranger', () => {
    expect(decideTransition(ringing(), { type: 'TOKEN' }, 'CALLEE', at(5)).outcome).toBe(
      'conflict',
    );
    expect(decideTransition(ended('HANGUP'), { type: 'TOKEN' }, 'CALLER', at(5)).outcome).toBe(
      'conflict',
    );
    expect(decideTransition(active(), { type: 'TOKEN' }, null, at(20)).outcome).toBe('denied');
  });

  it('T9: either party hangs up a running call: HANGUP by that side, the room goes', () => {
    for (const side of ['CALLER', 'CALLEE'] as const) {
      const decision = applied(decideTransition(active(), { type: 'END' }, side, at(100)));
      expect(decision.patch).toMatchObject({ endReason: 'HANGUP', endedBy: side });
      expect(decision.effects).toEqual({ ...NO_EFFECTS, deleteRoom: true });
    }
  });

  it('T9: end is only for a running call', () => {
    expect(decideTransition(ringing(), { type: 'END' }, 'CALLER', at(5)).outcome).toBe('conflict');
    expect(decideTransition(ended('HANGUP'), { type: 'END' }, 'CALLEE', at(5)).outcome).toBe(
      'conflict',
    );
  });

  it('T10: fewer than two joined 30 seconds after accept: FAILED', () => {
    const call = active({ answeredAt: at(10) });
    const failed = applied(
      decideTransition(call, { type: 'NOT_CONNECTED', joined: 1 }, null, at(40)),
    );
    expect(failed.patch).toMatchObject({ endReason: 'FAILED', endedBy: 'SYSTEM' });
    expect(failed.effects).toEqual({ ...NO_EFFECTS, deleteRoom: true });
    // Not yet, or both joined: nothing.
    expect(decideTransition(call, { type: 'NOT_CONNECTED', joined: 1 }, null, at(39)).outcome).toBe(
      'noop',
    );
    expect(decideTransition(call, { type: 'NOT_CONNECTED', joined: 2 }, null, at(60)).outcome).toBe(
      'noop',
    );
  });

  it('T11: the media dropped and did not come back: DROPPED', () => {
    const decision = applied(decideTransition(active(), { type: 'DROPPED' }, null, at(100)));
    expect(decision.patch).toMatchObject({ endReason: 'DROPPED', endedBy: 'SYSTEM' });
    expect(decision.effects).toEqual({ ...NO_EFFECTS, deleteRoom: true });
  });

  it('T12: two hours from the answer: LIMIT; one second before, nothing', () => {
    const call = active({ answeredAt: at(10) });
    const twoHours = 2 * 3600;
    expect(decideTransition(call, { type: 'LIMIT' }, null, at(10 + twoHours - 1)).outcome).toBe(
      'noop',
    );
    const decision = applied(decideTransition(call, { type: 'LIMIT' }, null, at(10 + twoHours)));
    expect(decision.patch).toMatchObject({ endReason: 'LIMIT' });
    expect(decision.effects.deleteRoom).toBe(true);
  });

  it('T13: the room missing 60 seconds (measured from when it was found gone): FAILED', () => {
    const call = active();
    const goneSince = at(100);
    expect(decideTransition(call, { type: 'ROOM_LOST', goneSince }, null, at(159)).outcome).toBe(
      'noop',
    );
    const decision = applied(
      decideTransition(call, { type: 'ROOM_LOST', goneSince }, null, at(160)),
    );
    expect(decision.patch).toMatchObject({ endReason: 'FAILED', endedBy: 'SYSTEM' });
  });

  it('T14: the caller cancels a call that was never rung: only the caller view closes', () => {
    for (const reason of ['DECLINED', 'NOT_RUNG'] as const) {
      expect(decideTransition(ended(reason), { type: 'CANCEL' }, 'CALLER', at(7))).toEqual({
        outcome: 'close-caller-view',
        callerClosedAt: at(7),
        notifyCaller: null,
        closeStreams: false,
      });
    }
  });

  it('T14: the timer closes the caller view of a never-rung call, once the ring is over', () => {
    for (const reason of ['DECLINED', 'NOT_RUNG'] as const) {
      expect(decideTransition(ended(reason), { type: 'TIMEOUT' }, null, at(30))).toEqual({
        outcome: 'close-caller-view',
        callerClosedAt: at(30),
        notifyCaller: null,
        closeStreams: false,
      });
      expect(decideTransition(ended(reason), { type: 'TIMEOUT' }, null, at(29)).outcome).toBe(
        'noop',
      );
    }
  });

  it('T14: a view that is already closed is not closed twice, and a cancel after it is a conflict', () => {
    const closed = ended('NOT_RUNG', { callerClosedAt: at(8) });
    expect(decideTransition(closed, { type: 'TIMEOUT' }, null, at(31)).outcome).toBe('noop');
    expect(decideTransition(closed, { type: 'CANCEL' }, 'CALLER', at(9)).outcome).toBe('conflict');
    // After the ring a cancel has nothing to cancel, for a rung call and a hidden one alike.
    expect(decideTransition(ended('NOT_RUNG'), { type: 'CANCEL' }, 'CALLER', at(30)).outcome).toBe(
      'conflict',
    );
    expect(decideTransition(ringing(), { type: 'CANCEL' }, 'CALLER', at(30)).outcome).toBe(
      'conflict',
    );
  });

  it('T15: a person who lost the race gets a conflict, the system gets nothing to do', () => {
    for (const reason of ['HANGUP', 'CANCELLED', 'MISSED', 'BLOCKED'] as const) {
      const call = ended(reason, { answeredAt: reason === 'BLOCKED' ? at(2) : null });
      expect(decideTransition(call, { type: 'ACCEPT' }, 'CALLEE', at(6)).outcome).toBe('conflict');
      expect(decideTransition(call, { type: 'DECLINE' }, 'CALLEE', at(6)).outcome).toBe('conflict');
      expect(decideTransition(call, { type: 'CANCEL' }, 'CALLER', at(6)).outcome).toBe('conflict');
      expect(decideTransition(call, { type: 'TIMEOUT' }, null, at(60)).outcome).toBe('noop');
      expect(decideTransition(call, { type: 'DROPPED' }, null, at(60)).outcome).toBe('noop');
      expect(decideTransition(call, { type: 'LIMIT' }, null, at(9999)).outcome).toBe('noop');
    }
    // Accept twice: the second finds an ACTIVE call.
    expect(decideTransition(active(), { type: 'ACCEPT' }, 'CALLEE', at(12)).outcome).toBe(
      'conflict',
    );
    // A call that has been answered is not cancelled.
    expect(decideTransition(active(), { type: 'CANCEL' }, 'CALLER', at(12)).outcome).toBe(
      'conflict',
    );
    // The timer or a drop for a call that is still ringing has no work.
    expect(decideTransition(ringing(), { type: 'DROPPED' }, null, at(5)).outcome).toBe('noop');
  });

  it('keeps the other side out: only the callee accepts and declines, only the caller cancels', () => {
    expect(decideTransition(ringing(), { type: 'ACCEPT' }, 'CALLER', at(5)).outcome).toBe('denied');
    expect(decideTransition(ringing(), { type: 'DECLINE' }, 'CALLER', at(5)).outcome).toBe(
      'denied',
    );
    expect(decideTransition(ringing(), { type: 'CANCEL' }, 'CALLEE', at(5)).outcome).toBe('denied');
    expect(decideTransition(active(), { type: 'END' }, null, at(5)).outcome).toBe('denied');
  });

  it('never writes anything but the decided end: answeredAt survives, endedAt is the clock', () => {
    const decision = applied(decideTransition(active(), { type: 'END' }, 'CALLER', at(100)));
    expect(decision.patch.answeredAt).toEqual(at(10));
    expect(decision.patch.endedAt).toEqual(at(100));
  });

  it('every event on every state decides without throwing', () => {
    const events: CallEvent[] = [
      { type: 'ACCEPT' },
      { type: 'DECLINE' },
      { type: 'CANCEL' },
      { type: 'END' },
      { type: 'TIMEOUT' },
      { type: 'BLOCK', blocker: 'CALLER' },
      { type: 'BLOCK', blocker: 'CALLEE' },
      { type: 'STANDING', who: 'CALLER' },
      { type: 'STANDING', who: 'CALLEE' },
      { type: 'ROOM_FINISHED', joined: 1 },
      { type: 'ROOM_FINISHED', joined: 2 },
      { type: 'NOT_CONNECTED', joined: 0 },
      { type: 'DROPPED' },
      { type: 'LIMIT' },
      { type: 'ROOM_LOST', goneSince: at(0) },
      { type: 'TOKEN' },
    ];
    for (const call of [ringing(), active(), ended('HANGUP'), ended('NOT_RUNG')]) {
      for (const event of events) {
        for (const by of ['CALLER', 'CALLEE', null] as const) {
          expect(() => decideTransition(call, event, by, at(5000))).not.toThrow();
        }
      }
    }
  });
});

describe('what the caller sees: a call that was never rung looks like one that was', () => {
  it('a rung call, a declined one and a never-rung one all ring for the caller until the end of the ring', () => {
    const calls = [ringing(), ended('DECLINED'), ended('NOT_RUNG')];
    for (const call of calls) {
      expect(callerView(call, at(1))).toBe('RINGING');
      expect(callerView(call, at(29.999))).toBe('RINGING');
      // Past the ring there is no call, whether or not the timer has run.
      expect(callerView(call, at(30))).toBeNull();
    }
  });

  it('once the view is closed, every caller-side read is null, for both kinds alike', () => {
    for (const call of [
      ended('DECLINED', { callerClosedAt: at(8) }),
      ended('NOT_RUNG', { callerClosedAt: at(8) }),
    ]) {
      expect(callerView(call, at(9))).toBeNull();
    }
  });

  it('a call that ended for another reason is null for the caller; a running one is ACTIVE', () => {
    for (const reason of ['CANCELLED', 'MISSED', 'HANGUP', 'FAILED'] as const) {
      expect(callerView(ended(reason), at(5))).toBeNull();
    }
    // A block or a suspension: silent while the ring runs only if nothing was answered (the callee's),
    // and closed once the caller's own screen ended or the call was running.
    for (const reason of ['BLOCKED', 'SUSPENDED'] as const) {
      expect(callerView(ended(reason), at(5))).toBe('RINGING');
      expect(callerView(ended(reason, { callerClosedAt: at(4) }), at(5))).toBeNull();
      expect(callerView(ended(reason, { answeredAt: at(2) }), at(5))).toBeNull();
      expect(callerView(ended(reason), at(31))).toBeNull();
    }
    expect(callerView(active(), at(5000))).toBe('ACTIVE');
  });

  it('the callee never sees a call that was not rung, and a ring past its end is gone', () => {
    expect(calleeView(ringing(), at(29))).toBe('RINGING');
    expect(calleeView(ringing(), at(30))).toBeNull();
    expect(calleeView(ended('DECLINED'), at(5))).toBeNull();
    expect(calleeView(ended('NOT_RUNG'), at(5))).toBeNull();
    expect(calleeView(active(), at(5))).toBe('ACTIVE');
  });

  it('the one-call check follows each side own view', () => {
    // The caller of a never-rung call is busy until the ring is over, the callee never was.
    expect(countsAsOpen(ended('NOT_RUNG'), CALLER, at(5))).toBe(true);
    expect(countsAsOpen(ended('NOT_RUNG'), CALLEE, at(5))).toBe(false);
    expect(countsAsOpen(ended('NOT_RUNG'), CALLER, at(31))).toBe(false);
    expect(countsAsOpen(ended('NOT_RUNG', { callerClosedAt: at(6) }), CALLER, at(7))).toBe(false);
    expect(countsAsOpen(ringing(), CALLER, at(5))).toBe(true);
    expect(countsAsOpen(ringing(), CALLEE, at(5))).toBe(true);
    expect(countsAsOpen(active(), CALLEE, at(500))).toBe(true);
    expect(countsAsOpen(ended('HANGUP'), CALLER, at(5))).toBe(false);
    expect(countsAsOpen(ringing(), 'someone else', at(5))).toBe(false);
  });
});

describe('who may call whom', () => {
  const ok: StartFacts = {
    callerStanding: true,
    tieLiving: true,
    blocked: false,
    bothHaveWritten: true,
    callerHasOpenCall: false,
    startedDay: 0,
    startedHour: 0,
    startedHourToCallee: 0,
  };

  it('a person in standing, in a living tie where both have written, may call', () => {
    expect(decideStart(ok)).toBe('OK');
  });

  it('the checks run in the spec order: standing, the tie and blocks, the first message, the open call, the limits', () => {
    const bad: StartFacts = {
      callerStanding: false,
      tieLiving: false,
      blocked: true,
      bothHaveWritten: false,
      callerHasOpenCall: true,
      startedDay: 99,
      startedHour: 99,
      startedHourToCallee: 99,
    };
    expect(decideStart(bad)).toBe('CALLER_NOT_ALLOWED');
    expect(decideStart({ ...bad, callerStanding: true })).toBe('NOT_FOUND');
    expect(decideStart({ ...bad, callerStanding: true, tieLiving: true })).toBe('NOT_FOUND');
    expect(decideStart({ ...bad, callerStanding: true, tieLiving: true, blocked: false })).toBe(
      'NOT_AVAILABLE',
    );
    expect(
      decideStart({
        ...bad,
        callerStanding: true,
        tieLiving: true,
        blocked: false,
        bothHaveWritten: true,
      }),
    ).toBe('IN_PROGRESS');
    expect(decideStart({ ...ok, startedHour: 99 })).toBe('RATE_LIMITED');
  });

  it('a block, a tie that is not theirs or has ended are the same not-found', () => {
    expect(decideStart({ ...ok, blocked: true })).toBe('NOT_FOUND');
    expect(decideStart({ ...ok, tieLiving: false })).toBe('NOT_FOUND');
  });

  it('a call is never the first contact: both must have written', () => {
    expect(decideStart({ ...ok, bothHaveWritten: false })).toBe('NOT_AVAILABLE');
  });

  it('the limits: 20 a day, 5 an hour, 3 an hour to one person; one under is fine', () => {
    expect(CALL_LIMITS).toMatchObject({ perDay: 20, perHour: 5, perHourToSamePerson: 3 });
    expect(decideStart({ ...ok, startedDay: 19, startedHour: 4, startedHourToCallee: 2 })).toBe(
      'OK',
    );
    expect(decideStart({ ...ok, startedDay: 20 })).toBe('RATE_LIMITED');
    expect(decideStart({ ...ok, startedHour: 5 })).toBe('RATE_LIMITED');
    expect(decideStart({ ...ok, startedHourToCallee: 3 })).toBe('RATE_LIMITED');
  });
});

describe('whether the callee is rung', () => {
  const rung: RingFacts = {
    calleeCallsOn: true,
    calleeTermsCurrent: true,
    calleeSuspended: false,
    calleeBusy: false,
  };

  it('rings a reachable callee, whether or not they have a page open or a device', () => {
    expect(decideRing(rung)).toBe('RING');
  });

  it('is NOT_RUNG for each of the four reasons, which the caller cannot tell apart', () => {
    expect(decideRing({ ...rung, calleeCallsOn: false })).toBe('NOT_RUNG');
    expect(decideRing({ ...rung, calleeTermsCurrent: false })).toBe('NOT_RUNG');
    expect(decideRing({ ...rung, calleeSuspended: true })).toBe('NOT_RUNG');
    expect(decideRing({ ...rung, calleeBusy: true })).toBe('NOT_RUNG');
  });
});

describe('what a report keeps of a call', () => {
  const call = {
    app: 'SWIPE' as const,
    callerId: CALLER,
    calleeId: CALLEE,
    createdAt: T0,
    answeredAt: at(10),
    endedAt: at(70),
    endReason: 'HANGUP' as const,
  };

  it('copies the facts from the reporter side and nothing else', () => {
    expect(buildCallInfo(call, CALLEE)).toEqual({
      app: 'SWIPE',
      role: 'CALLEE',
      startedAt: T0.toISOString(),
      answeredAt: at(10).toISOString(),
      endedAt: at(70).toISOString(),
      endReason: 'HANGUP',
    });
    expect(buildCallInfo(call, CALLER)?.role).toBe('CALLER');
  });

  it('keeps a call that was never answered or is still open with nulls', () => {
    const open = buildCallInfo(
      { ...call, answeredAt: null, endedAt: null, endReason: null },
      CALLER,
    );
    expect(open).toMatchObject({ answeredAt: null, endedAt: null, endReason: null });
  });

  it('keeps the true reason in a report copy, which only the team reads', () => {
    for (const endReason of ['DECLINED', 'MISSED', 'NOT_RUNG', 'BLOCKED', 'SUSPENDED'] as const) {
      expect(buildCallInfo({ ...call, endReason }, CALLER)?.endReason).toBe(endReason);
    }
    expect(buildCallInfo({ ...call, endReason: 'DECLINED' }, CALLEE)?.endReason).toBe('DECLINED');
    expect(buildCallInfo({ ...call, endReason: 'NOT_RUNG' }, CALLEE)).toBeNull();
  });

  it('shows the caller the same value and time for a rung call and a never-rung one, whatever ended it', () => {
    // The same instant in each case: the caller's own screen ended at `closed`.
    const never = (over: Partial<CallRow>) => ({
      ...ended('NOT_RUNG', { callerClosedAt: at(8), endedAt: at(0) }),
      ...over,
    });
    const rung = (over: Partial<CallRow>) => ({
      ...ended('CANCELLED', { callerClosedAt: at(8), endedAt: at(8) }),
      ...over,
    });
    const want = { endReason: 'NO_ANSWER', endedAt: at(8) };
    // They cancel during the ring: a rung call is CANCELLED, a never-rung one is closed by the cancel.
    expect(shownEnd(rung({}), 'CALLER', at(100))).toEqual(want);
    expect(shownEnd(never({}), 'CALLER', at(100))).toEqual(want);
    // A block or a suspension during the ring.
    for (const endReason of ['BLOCKED', 'SUSPENDED'] as const) {
      expect(shownEnd(rung({ endReason }), 'CALLER', at(100))).toEqual(want);
      expect(shownEnd(never({}), 'CALLER', at(100))).toEqual(want);
    }
    // The callee's block or suspension during the ring: the caller reads the end of the ring, not the moment.
    for (const endReason of ['BLOCKED', 'SUSPENDED'] as const) {
      expect(shownEnd(ended(endReason, { endedAt: at(8) }), 'CALLER', at(100))).toEqual({
        endReason: 'NO_ANSWER',
        endedAt: at(30),
      });
      expect(shownEnd(ended(endReason, { endedAt: at(8) }), 'CALLER', at(20))).toEqual({
        endReason: null,
        endedAt: null,
      });
    }
    // The timer: a missed call and a never-rung one close together.
    expect(
      shownEnd(
        rung({ endReason: 'MISSED', endedAt: at(30), callerClosedAt: at(30) }),
        'CALLER',
        at(100),
      ),
    ).toEqual({ endReason: 'NO_ANSWER', endedAt: at(30) });
    expect(shownEnd(never({ callerClosedAt: at(30) }), 'CALLER', at(100))).toEqual({
      endReason: 'NO_ANSWER',
      endedAt: at(30),
    });
    // A decline leaves the caller ringing until the end of the ring: the moment of the decline is not shown.
    expect(shownEnd(ended('DECLINED', { endedAt: at(5) }), 'CALLER', at(100))).toEqual({
      endReason: 'NO_ANSWER',
      endedAt: at(30),
    });
    expect(shownEnd(ended('NOT_RUNG', { endedAt: at(0) }), 'CALLER', at(100))).toEqual({
      endReason: 'NO_ANSWER',
      endedAt: at(30),
    });
  });

  it('end to end: what the caller is shown after each event is the same for a rung call and a never-rung one', () => {
    const run = (row: CallRow, event: CallEvent, by: 'CALLER' | null, nowAt: number): CallRow => {
      const decision = decideTransition(row, event, by, at(nowAt));
      if (decision.outcome === 'apply') return { ...row, ...decision.patch };
      if (decision.outcome === 'close-caller-view') {
        return { ...row, callerClosedAt: decision.callerClosedAt };
      }
      throw new Error(`unexpected ${decision.outcome}`);
    };
    // A rung call that was declined at 5 s is a never-rung one for the caller's purposes: both ring on.
    const hiddenKinds = [
      ended('NOT_RUNG', { endedAt: at(0) }),
      ended('DECLINED', { endedAt: at(5) }),
    ];
    const events: Array<[CallEvent, 'CALLER' | null, number]> = [
      [{ type: 'CANCEL' }, 'CALLER', 8],
      [{ type: 'BLOCK', blocker: 'CALLER' }, null, 8],
      [{ type: 'STANDING', who: 'CALLER' }, null, 8],
      [{ type: 'TIMEOUT' }, null, 30],
    ];
    for (const [event, by, nowAt] of events) {
      const shownRung = shownEnd(run(ringing(), event, by, nowAt), 'CALLER', at(100));
      for (const hidden of hiddenKinds) {
        expect(shownEnd(run(hidden, event, by, nowAt), 'CALLER', at(100))).toEqual(shownRung);
      }
      expect(shownRung).toEqual({ endReason: 'NO_ANSWER', endedAt: at(nowAt) });
    }
  });

  it('shows a call still ringing for the caller as open, whether it was rung or not', () => {
    // The export reads the caller's calls through the caller-side view: at 8 s, with no cancel, a
    // rung call, a declined one and a never-rung one give the same.
    for (const row of [
      ringing(),
      ended('DECLINED', { endedAt: at(5) }),
      ended('NOT_RUNG', { endedAt: at(0) }),
    ]) {
      expect(shownEnd(row, 'CALLER', at(8))).toEqual({ endReason: null, endedAt: null });
    }
    // The ring is over: the same two now read NO_ANSWER at the end of the ring.
    expect(shownEnd(ended('NOT_RUNG', { endedAt: at(0) }), 'CALLER', at(30))).toEqual({
      endReason: 'NO_ANSWER',
      endedAt: at(30),
    });
  });

  it('shows each person exactly this of an answered call, and the callee theirs (the whole table)', () => {
    const answeredEnd = (endReason: CallRow['endReason']) =>
      ended(endReason, { answeredAt: at(10), endedAt: at(70) });
    const expected = {
      CANCELLED: 'CANCELLED',
      BLOCKED: 'ENDED',
      SUSPENDED: 'ENDED',
      HANGUP: 'HANGUP',
      DROPPED: 'DROPPED',
      LIMIT: 'LIMIT',
      FAILED: 'FAILED',
    };
    for (const [reason, shown] of Object.entries(expected)) {
      for (const role of ['CALLER', 'CALLEE'] as const) {
        expect(shownEnd(answeredEnd(reason as AdultCallEnd), role, at(100))).toEqual({
          endReason: shown,
          endedAt: at(70),
        });
      }
    }
    // The callee knows what they did and what happened to them; a call never rung is absent.
    expect(shownEnd(ended('DECLINED'), 'CALLEE', at(100))).toEqual({
      endReason: 'DECLINED',
      endedAt: at(5),
    });
    expect(shownEnd(ended('MISSED'), 'CALLEE', at(100))).toEqual({
      endReason: 'MISSED',
      endedAt: at(5),
    });
    expect(shownEnd(ended('BLOCKED'), 'CALLEE', at(100))).toEqual({
      endReason: 'ENDED',
      endedAt: at(5),
    });
    expect(shownEnd(ended('NOT_RUNG'), 'CALLEE', at(100))).toBeNull();
    // A call that has not ended has nothing to show.
    expect(shownEnd(ringing(), 'CALLER', at(10))).toEqual({ endReason: null, endedAt: null });
    expect(shownEnd(active(), 'CALLEE', at(100))).toEqual({ endReason: null, endedAt: null });
  });

  it('reads a ring that is over and not yet ended as no answer at the end of the ring', () => {
    // Rung, past its ring, the timer not run yet: the same as a never-rung call in that window.
    expect(shownEnd(ringing(), 'CALLER', at(100))).toEqual({
      endReason: 'NO_ANSWER',
      endedAt: at(30),
    });
    expect(shownEnd(ringing({ callerClosedAt: at(31) }), 'CALLER', at(100))).toEqual({
      endReason: 'NO_ANSWER',
      endedAt: at(31),
    });
  });

  it('passes FAILED through to the caller of a call that never started', () => {
    expect(shownEnd(ended('FAILED', { endedAt: at(8) }), 'CALLER', at(100))).toEqual({
      endReason: 'FAILED',
      endedAt: at(8),
    });
  });

  it('is null for a person who is not a party, and for an app with no calls', () => {
    expect(buildCallInfo(call, 'x')).toBeNull();
    expect(buildCallInfo({ ...call, app: 'VIDEOCHAT' }, CALLER)).toBeNull();
  });
});

describe('the caller gate in the app of the call', () => {
  const TERMS = '2026-12-18.1';
  const entry = (over: Partial<NonNullable<Parameters<typeof callerGate>[0]['profile']>> = {}) => ({
    active: true,
    profile: { termsVersion: TERMS, name: 'ana', suspended: false, ...over },
  });

  it('answers with the first thing missing, in the order of the app gates', () => {
    expect(callerGate(entry(), TERMS)).toBe('OK');
    expect(callerGate({ active: true, profile: null }, TERMS)).toBe('NOT_ENTERED');
    expect(callerGate(entry({ termsVersion: '2026-12-04.2' }), TERMS)).toBe('OLD_TERMS');
    expect(callerGate(entry({ suspended: true }), TERMS)).toBe('SUSPENDED');
    expect(callerGate(entry({ name: null }), TERMS)).toBe('NO_NAME');
    expect(callerGate({ ...entry(), active: false }, TERMS)).toBe('SUSPENDED');
    // Old terms come before a suspension, as in the apps: the person is sent to the rules first.
    expect(callerGate(entry({ termsVersion: 'x', suspended: true }), TERMS)).toBe('OLD_TERMS');
  });
});

describe('a call that could not start (capacity or the media server)', () => {
  it('ends FAILED by the system, deletes the incoming entry and the room, and revokes nobody', () => {
    const decision = applied(
      decideTransition(ringing(), { type: 'START_FAILED' }, 'CALLEE', at(5)),
    );
    expect(decision.patch).toMatchObject({
      state: 'ENDED',
      endReason: 'FAILED',
      endedBy: 'SYSTEM',
      endedAt: at(5),
    });
    expect(decision.effects.deleteIncomingEntry).toBe(true);
    expect(decision.effects.revokeIdentities).toBe(false);
  });

  it('is a conflict for a call that is no longer ringing', () => {
    expect(decideTransition(active(), { type: 'START_FAILED' }, 'CALLEE', at(5))).toEqual({
      outcome: 'conflict',
    });
  });
});

describe('a room that the SFU finished', () => {
  it('ends DROPPED when both had joined and FAILED when fewer did', () => {
    const joinedBoth = applied(
      decideTransition(active(), { type: 'ROOM_FINISHED', joined: 2 }, null, at(60)),
    );
    expect(joinedBoth.patch).toMatchObject({ endReason: 'DROPPED' });
    expect(joinedBoth.effects.deleteRoom).toBe(true);
    for (const joined of [0, 1]) {
      const never = applied(
        decideTransition(active(), { type: 'ROOM_FINISHED', joined }, null, at(60)),
      );
      expect(never.patch).toMatchObject({ endReason: 'FAILED' });
    }
    expect(
      decideTransition(ended('HANGUP'), { type: 'ROOM_FINISHED', joined: 2 }, null, at(60)).outcome,
    ).toBe('noop');
  });
});

describe('a tie that ended during a call', () => {
  it('ends TIE_ENDED by the side that left, silent for the caller when the callee left', () => {
    const byCallee = applied(
      decideTransition(ringing(), { type: 'TIE_ENDED', who: 'CALLEE' }, null, at(5)),
    );
    expect(byCallee.patch).toMatchObject({
      endReason: 'TIE_ENDED',
      endedBy: 'CALLEE',
      callerClosedAt: null,
    });
    const byCaller = applied(
      decideTransition(ringing(), { type: 'TIE_ENDED', who: 'CALLER' }, null, at(5)),
    );
    expect(byCaller.patch).toMatchObject({ endReason: 'TIE_ENDED', callerClosedAt: at(5) });
    const running = applied(
      decideTransition(active(), { type: 'TIE_ENDED', who: 'CALLEE' }, null, at(50)),
    );
    expect(running.effects).toEqual({ ...NO_EFFECTS, deleteRoom: true, revokeIdentities: true });
  });

  it('keeps ringing for the caller after the callee left, like the other hidden ends', () => {
    expect(callerView(ended('TIE_ENDED'), at(5))).toBe('RINGING');
    expect(
      decideTransition(ended('TIE_ENDED'), { type: 'TIE_ENDED', who: 'CALLEE' }, null, at(6))
        .outcome,
    ).toBe('noop');
  });

  it('is found by an accept or a token when the event has not arrived: TIE_ENDED, refused', () => {
    const facts = { blocker: null, outOfStanding: null, tieGone: true } as const;
    const accept = applied(decideTransition(ringing(), { type: 'ACCEPT' }, 'CALLEE', at(5), facts));
    expect(accept.refused).toBe(true);
    expect(accept.patch).toMatchObject({ endReason: 'TIE_ENDED' });
    const token = applied(decideTransition(active(), { type: 'TOKEN' }, 'CALLER', at(50), facts));
    expect(token.patch).toMatchObject({ endReason: 'TIE_ENDED', answeredAt: at(10) });
    expect(token.effects.deleteRoom).toBe(true);
  });

  it('reads ENDED, and CANCELLED for the callee of a ring the caller ended on their own side', () => {
    expect(shownEnd(ended('TIE_ENDED', { answeredAt: at(2) }), 'CALLEE', at(60))).toMatchObject({
      endReason: 'ENDED',
    });
    // The caller left: their screen and the end are the same instant, the callee was told cancelled.
    for (const reason of ['BLOCKED', 'SUSPENDED', 'TIE_ENDED'] as const) {
      expect(
        shownEnd(ended(reason, { callerClosedAt: at(5), endedAt: at(5) }), 'CALLEE', at(60)),
      ).toEqual({ endReason: 'CANCELLED', endedAt: at(5) });
      // The callee left: the caller's screen closed later, at the end of the ring; still ENDED.
      expect(
        shownEnd(ended(reason, { callerClosedAt: at(30), endedAt: at(5) }), 'CALLEE', at(60)),
      ).toEqual({ endReason: 'ENDED', endedAt: at(5) });
    }
  });
});
