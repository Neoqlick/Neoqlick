import { describe, expect, it } from 'vitest';
import { endKindOf, reduce, type CallAction, type CallState } from './call-machine';
import type { CallEvent, OpenCall } from './calls';

const ID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const TIE = '33333333-3333-4333-8333-333333333333';
const RING = '2027-01-02T10:00:30.000Z';

const open = (over: Partial<OpenCall> = {}): OpenCall => ({
  id: ID,
  tieId: TIE,
  role: 'CALLER',
  state: 'RINGING',
  name: 'Alex',
  ringExpiresAt: RING,
  answeredAt: null,
  ...over,
});

const run = (state: CallState, ...actions: CallAction[]) => actions.reduce(reduce, state);
const event = (e: CallEvent): CallAction => ({ type: 'event', event: e, tieId: TIE });
const calling: CallState = { phase: 'calling', id: ID, ringExpiresAt: RING, mine: true };
const ringing: CallState = { phase: 'ringing', id: ID, ringExpiresAt: RING };

describe('opening the page', () => {
  it('starts a call when the person asked for one and nothing is open', () => {
    expect(
      reduce(
        { phase: 'loading' },
        { type: 'open', current: null, tieId: TIE, start: true, mine: true },
      ),
    ).toEqual({
      phase: 'starting',
    });
  });

  it('says "gone" when a push opens a call that has ended', () => {
    expect(
      reduce(
        { phase: 'loading' },
        { type: 'open', current: null, tieId: TIE, start: false, mine: true },
      ),
    ).toEqual({ phase: 'ended', reason: 'gone' });
  });

  it('resumes the open call of the same conversation, whatever the page was asked', () => {
    const from = (current: OpenCall, start: boolean) =>
      reduce({ phase: 'loading' }, { type: 'open', current, tieId: TIE, start, mine: true });
    expect(from(open(), true)).toEqual({
      phase: 'calling',
      id: ID,
      ringExpiresAt: RING,
      mine: true,
    });
    expect(from(open({ role: 'CALLEE' }), false)).toEqual({
      phase: 'ringing',
      id: ID,
      ringExpiresAt: RING,
    });
    expect(from(open({ state: 'ACTIVE', role: 'CALLEE' }), false)).toEqual({
      phase: 'connecting',
      id: ID,
      role: 'CALLEE',
    });
  });

  it('never starts a second call: another one is open (busy), or the push was for one that ended', () => {
    const elsewhere = open({ tieId: OTHER });
    expect(
      reduce(
        { phase: 'loading' },
        { type: 'open', current: elsewhere, tieId: TIE, start: true, mine: true },
      ),
    ).toEqual({ phase: 'ended', reason: 'busy', elsewhere: { tieId: OTHER } });
    expect(
      reduce(
        { phase: 'loading' },
        { type: 'open', current: elsewhere, tieId: TIE, start: false, mine: true },
      ),
    ).toEqual({ phase: 'ended', reason: 'gone' });
  });
});

describe('starting', () => {
  it('rings after the start, and says why it could not without saying more', () => {
    const starting: CallState = { phase: 'starting' };
    expect(reduce(starting, { type: 'started', id: ID, ringExpiresAt: RING })).toEqual(calling);
    expect(reduce(starting, { type: 'startFailed', error: 'busy' })).toEqual({
      phase: 'ended',
      reason: 'busy',
    });
    expect(reduce(starting, { type: 'startFailed', error: 'later' })).toMatchObject({
      reason: 'later',
    });
    expect(reduce(starting, { type: 'startFailed', error: 'unavailable' })).toMatchObject({
      reason: 'unavailable',
    });
  });

  it('takes the call from the snapshot when the answer to the start was lost', () => {
    const state = reduce({ phase: 'starting' }, event({ type: 'snapshot', call: open() }));
    expect(state).toEqual(calling);
  });

  it('ignores a started answer that comes after the page moved on', () => {
    expect(reduce(ringing, { type: 'started', id: OTHER, ringExpiresAt: RING })).toEqual(ringing);
  });
});

describe('the caller', () => {
  it('goes on to connect when the other person accepts', () => {
    expect(run(calling, event({ type: 'accepted', id: ID }))).toEqual({
      phase: 'connecting',
      id: ID,
      role: 'CALLER',
    });
  });

  it('reads a missed ring as "no answer", and never says the other person declined', () => {
    // A decline keeps the ring going; the only end the caller ever reads is `missed`.
    expect(run(calling, event({ type: 'ended', id: ID, reason: 'missed' }))).toEqual({
      phase: 'ended',
      reason: 'noAnswer',
      id: ID,
    });
    // A call the page missed the end of reads the same way.
    expect(run(calling, event({ type: 'snapshot', call: null }))).toEqual({
      phase: 'ended',
      reason: 'noAnswer',
      id: ID,
    });
  });

  it('ignores the events of another call', () => {
    expect(run(calling, event({ type: 'ended', id: OTHER, reason: 'missed' }))).toEqual(calling);
    expect(run(calling, event({ type: 'accepted', id: OTHER }))).toEqual(calling);
  });

  it('finds out from a snapshot that the call was answered while the stream was away', () => {
    expect(run(calling, event({ type: 'snapshot', call: open({ state: 'ACTIVE' }) }))).toEqual({
      phase: 'connecting',
      id: ID,
      role: 'CALLER',
    });
  });

  it('ends when the snapshot holds another call', () => {
    expect(run(calling, event({ type: 'snapshot', call: open({ id: OTHER }) }))).toMatchObject({
      phase: 'ended',
    });
  });
});

describe('the callee on the page', () => {
  it('connects once its own accept is said yes, and a second accept changes nothing', () => {
    const connecting = run(ringing, { type: 'acceptedByMe' });
    expect(connecting).toEqual({ phase: 'connecting', id: ID, role: 'CALLEE' });
    expect(run(connecting, { type: 'acceptedByMe' })).toEqual(connecting);
  });

  it('tells a cancel, a missed ring and anything else apart', () => {
    expect(run(ringing, event({ type: 'ended', id: ID, reason: 'cancelled' }))).toMatchObject({
      reason: 'cancelled',
    });
    expect(run(ringing, event({ type: 'ended', id: ID, reason: 'missed' }))).toMatchObject({
      reason: 'missed',
    });
    // Another window answered: the page says it is over, and nothing about why.
    expect(run(ringing, event({ type: 'ended', id: ID, reason: 'ended' }))).toMatchObject({
      reason: 'ended',
    });
    expect(run(ringing, event({ type: 'snapshot', call: null }))).toMatchObject({
      reason: 'missed',
    });
  });
});

describe('the call itself', () => {
  const connecting: CallState = { phase: 'connecting', id: ID, role: 'CALLER' };

  it('is live when the media is joined', () => {
    expect(run(connecting, { type: 'joined' })).toEqual({ phase: 'live', id: ID, role: 'CALLER' });
    expect(run(calling, { type: 'joined' })).toEqual(calling);
  });

  it('ends on any end and on a failure', () => {
    const live = run(connecting, { type: 'joined' });
    expect(run(live, event({ type: 'ended', id: ID, reason: 'ended' }))).toMatchObject({
      reason: 'ended',
    });
    expect(run(live, event({ type: 'ended', id: ID, reason: 'failed' }))).toMatchObject({
      reason: 'failed',
    });
    expect(run(live, event({ type: 'snapshot', call: null }))).toMatchObject({ reason: 'ended' });
    expect(run(live, { type: 'hungUp' })).toMatchObject({ reason: 'ended' });
    expect(run(live, { type: 'lost', why: 'replaced' })).toMatchObject({ reason: 'replaced' });
  });

  it('stays over once it is over', () => {
    const over: CallState = { phase: 'ended', reason: 'ended' };
    expect(run(over, event({ type: 'accepted', id: ID }), { type: 'acceptedByMe' })).toEqual(over);
    expect(run(over, event({ type: 'snapshot', call: open() }))).toEqual(over);
  });
});

describe('a refused action', () => {
  it('ends the call with the words for what was refused', () => {
    expect(run(ringing, { type: 'over', reason: endKindOf.unavailable })).toMatchObject({
      reason: 'unavailable',
    });
    expect(run(ringing, { type: 'over', reason: endKindOf.ended })).toMatchObject({
      reason: 'gone',
    });
    expect(run(ringing, { type: 'over' })).toMatchObject({ reason: 'ended' });
  });
});

describe('a second read of the open call', () => {
  it('changes nothing once the page has decided (a page drawn twice must not start twice)', () => {
    const first = run(
      { phase: 'loading' },
      { type: 'open', current: null, tieId: TIE, start: true, mine: true },
    );
    expect(first).toEqual({ phase: 'starting' });
    const started = run(first, { type: 'started', id: ID, ringExpiresAt: RING });
    expect(run(started, { type: 'open', current: null, tieId: TIE, start: true, mine: true })).toBe(
      started,
    );
  });
});

describe('a call that another device answered', () => {
  const event2 = (e: CallEvent, mine: boolean): CallAction => ({
    type: 'event',
    event: e,
    tieId: TIE,
    mine,
  });
  const active = open({ state: 'ACTIVE', role: 'CALLEE' });

  it('opens nothing on reading an active call this tab never answered or started', () => {
    const from = (mine: boolean) =>
      reduce(
        { phase: 'loading' },
        { type: 'open', current: active, tieId: TIE, start: false, mine },
      );
    expect(from(false)).toEqual({ phase: 'elsewhere', id: ID, role: 'CALLEE' });
    expect(from(true)).toEqual({ phase: 'connecting', id: ID, role: 'CALLEE' });
  });

  it('does not join on the answered event or snapshot of a ring it only showed', () => {
    expect(run(ringing, event2({ type: 'snapshot', call: active }, false))).toMatchObject({
      phase: 'elsewhere',
    });
    expect(
      run({ ...calling, mine: false } as CallState, event2({ type: 'accepted', id: ID }, false)),
    ).toMatchObject({
      phase: 'elsewhere',
    });
    expect(run(ringing, event2({ type: 'snapshot', call: active }, true))).toMatchObject({
      phase: 'connecting',
    });
  });

  it('joins only when the person says so, and ends with the call', () => {
    const elsewhere: CallState = { phase: 'elsewhere', id: ID, role: 'CALLEE' };
    expect(run(elsewhere, { type: 'join' })).toEqual({
      phase: 'connecting',
      id: ID,
      role: 'CALLEE',
    });
    expect(run(elsewhere, event({ type: 'ended', id: ID, reason: 'ended' }))).toMatchObject({
      phase: 'ended',
      id: ID,
    });
    expect(run(elsewhere, event({ type: 'snapshot', call: null }))).toMatchObject({
      phase: 'ended',
    });
  });
});

describe('the end keeps the call for a report, and a start that is answered busy', () => {
  it('keeps the id of the call that ended, by any way it ends', () => {
    const live: CallState = { phase: 'live', id: ID, role: 'CALLER' };
    expect(run(live, event({ type: 'ended', id: ID, reason: 'ended' }))).toMatchObject({ id: ID });
    expect(run(live, { type: 'hungUp' })).toMatchObject({ id: ID });
    expect(run(live, { type: 'lost', why: 'failed' })).toMatchObject({ id: ID });
    expect(run(live, { type: 'over' })).toMatchObject({ id: ID });
  });

  it('hanging up while the start is on its way ends the page at once', () => {
    expect(run({ phase: 'starting' }, { type: 'hungUp' })).toMatchObject({ phase: 'ended' });
  });

  it('follows the call the server says is open when the start is refused as busy', () => {
    const starting: CallState = { phase: 'starting' };
    const resume = (current: OpenCall, mine: boolean) =>
      run(starting, { type: 'resume', current, tieId: TIE, mine });
    expect(resume(open(), true)).toEqual(calling);
    // Active, and not this window's: it shows it is elsewhere, never joins.
    expect(resume(open({ state: 'ACTIVE' }), false)).toEqual({
      phase: 'elsewhere',
      id: ID,
      role: 'CALLER',
    });
    expect(resume(open({ tieId: OTHER }), false)).toEqual({
      phase: 'ended',
      reason: 'busy',
      elsewhere: { tieId: OTHER },
    });
  });

  it('hanging up before the page has read the call ends it, so no start begins', () => {
    expect(run({ phase: 'loading' }, { type: 'hungUp' })).toMatchObject({ phase: 'ended' });
    expect(
      run(
        { phase: 'loading' },
        { type: 'hungUp' },
        { type: 'open', current: null, tieId: TIE, start: true, mine: true },
      ),
    ).toMatchObject({ phase: 'ended' });
  });
});

describe('a window of the caller that did not start the call', () => {
  const from = (mine: boolean) =>
    reduce({ phase: 'loading' }, { type: 'open', current: open(), tieId: TIE, start: false, mine });
  const marked = (e: CallEvent): CallAction => ({
    type: 'event',
    event: e,
    tieId: TIE,
    mine: true,
  });

  it('only shows the ring, and is "elsewhere" when it is answered, whatever a mark says later', () => {
    const second = from(false);
    expect(second).toMatchObject({ phase: 'calling', mine: false });
    expect(run(second, marked({ type: 'accepted', id: ID }))).toMatchObject({
      phase: 'elsewhere',
    });
    expect(
      run(second, marked({ type: 'snapshot', call: open({ state: 'ACTIVE' }) })),
    ).toMatchObject({ phase: 'elsewhere' });
  });

  it('owns it when it started it', () => {
    expect(from(true)).toMatchObject({ phase: 'calling', mine: true });
  });
});

describe('a snapshot that finds the call while the start is on its way', () => {
  const starting: CallState = { phase: 'starting' };
  const snap = (call: OpenCall): CallAction => ({
    type: 'event',
    event: { type: 'snapshot', call },
    tieId: TIE,
  });

  it('takes a ringing call the caller made, and does not join one that is already active', () => {
    expect(run(starting, snap(open()))).toMatchObject({ phase: 'calling', mine: true });
    expect(run(starting, snap(open({ state: 'ACTIVE' })))).toMatchObject({ phase: 'elsewhere' });
  });
});
