import { describe, expect, it } from 'vitest';
import {
  decideAdmission,
  decideKindChange,
  SFU_SEAT_SHARE,
  SFU_SEAT_UNITS,
  shareLimit,
  type SfuAdmissionState,
} from './sfu-capacity.rules.js';

const NOW = new Date('2026-12-18T10:00:00Z');
const BUDGET = 400;
const later = new Date(NOW.getTime() + 60_000);
const earlier = new Date(NOW.getTime() - 1);

const state = (over: Partial<SfuAdmissionState> & { live?: number; vc?: number } = {}) => {
  const live = over.live ?? 0;
  const vc = over.vc ?? 0;
  return {
    existing: over.existing ?? null,
    usage: over.usage ?? { LIVE: live, VIDEOCHAT: vc },
    total: over.total ?? live + vc,
  } satisfies SfuAdmissionState;
};

describe('the shares and the units', () => {
  it('Live may use 240 of 400 units and Videochat 320', () => {
    expect(shareLimit('LIVE', BUDGET)).toBe(240);
    expect(shareLimit('VIDEOCHAT', BUDGET)).toBe(320);
    expect(shareLimit('LIVE', 10)).toBe(6);
  });

  it('sizes: a Videochat or call participant 3, a Live viewer 1, a Live host 4', () => {
    expect(SFU_SEAT_UNITS).toEqual({ VIDEOCHAT: 3, LIVE_VIEWER: 1, LIVE_PUBLISHER: 4, CALL: 3 });
    expect(SFU_SEAT_SHARE).toEqual({
      VIDEOCHAT: 'VIDEOCHAT',
      LIVE_VIEWER: 'LIVE',
      LIVE_PUBLISHER: 'LIVE',
      CALL: 'VIDEOCHAT',
    });
  });
});

describe('decideAdmission (C1 to C8)', () => {
  it('C1: a live seat of the same identity is a rejoin, even with everything full', () => {
    const full = state({
      existing: { releasedAt: null, expiresAt: later },
      usage: { LIVE: 240, VIDEOCHAT: 320 },
      total: 400,
    });
    expect(decideAdmission(full, 'VIDEOCHAT', BUDGET, NOW)).toBe('rejoin');
    expect(decideAdmission(full, 'LIVE_VIEWER', BUDGET, NOW)).toBe('rejoin');
  });

  it('C2: with room it is admitted', () => {
    expect(decideAdmission(state(), 'VIDEOCHAT', BUDGET, NOW)).toBe('admit');
    expect(decideAdmission(state({ live: 239 }), 'LIVE_VIEWER', BUDGET, NOW)).toBe('admit');
  });

  it('C3: the whole budget is never passed', () => {
    const s = state({ usage: { LIVE: 100, VIDEOCHAT: 298 }, total: 398 });
    expect(decideAdmission(s, 'VIDEOCHAT', BUDGET, NOW)).toBe('full');
    expect(decideAdmission(s, 'LIVE_VIEWER', BUDGET, NOW)).toBe('admit');
    expect(decideAdmission(s, 'LIVE_PUBLISHER', BUDGET, NOW)).toBe('full');
  });

  it('C4: Live stops at 60%', () => {
    expect(decideAdmission(state({ live: 240 }), 'LIVE_VIEWER', BUDGET, NOW)).toBe('full');
    expect(decideAdmission(state({ live: 237 }), 'LIVE_PUBLISHER', BUDGET, NOW)).toBe('full');
    expect(decideAdmission(state({ live: 236 }), 'LIVE_PUBLISHER', BUDGET, NOW)).toBe('admit');
  });

  it('C5: Videochat stops at 80%', () => {
    expect(decideAdmission(state({ vc: 318 }), 'VIDEOCHAT', BUDGET, NOW)).toBe('full');
    expect(decideAdmission(state({ vc: 317 }), 'VIDEOCHAT', BUDGET, NOW)).toBe('admit');
  });

  it('C5: a call participant counts inside Videochat share, with Videochat seats', () => {
    expect(decideAdmission(state({ vc: 318 }), 'CALL', BUDGET, NOW)).toBe('full');
    expect(decideAdmission(state({ vc: 317 }), 'CALL', BUDGET, NOW)).toBe('admit');
    // Live's share is not touched by calls: a full Live still admits a call.
    expect(decideAdmission(state({ live: 240 }), 'CALL', BUDGET, NOW)).toBe('admit');
  });

  it('C6: a released or expired seat of the same identity is a new request', () => {
    const released = state({ existing: { releasedAt: earlier, expiresAt: later }, live: 240 });
    expect(decideAdmission(released, 'LIVE_VIEWER', BUDGET, NOW)).toBe('full');
    const expired = state({ existing: { releasedAt: null, expiresAt: earlier }, live: 240 });
    expect(decideAdmission(expired, 'LIVE_VIEWER', BUDGET, NOW)).toBe('full');
    expect(decideAdmission(expired, 'VIDEOCHAT', BUDGET, NOW)).toBe('admit');
    // A seat that expires exactly now no longer counts as held.
    const edge = state({ existing: { releasedAt: null, expiresAt: NOW } });
    expect(decideAdmission(edge, 'VIDEOCHAT', BUDGET, NOW)).toBe('admit');
  });

  it('C7: a full Live does not keep Videochat out', () => {
    expect(decideAdmission(state({ live: 240 }), 'VIDEOCHAT', BUDGET, NOW)).toBe('admit');
  });

  it('C8: a full Videochat leaves at least 80 units for a Live host', () => {
    const s = state({ vc: 318 });
    expect(decideAdmission(s, 'VIDEOCHAT', BUDGET, NOW)).toBe('full');
    expect(decideAdmission(s, 'LIVE_PUBLISHER', BUDGET, NOW)).toBe('admit');
  });
});
const stateOf = (kind: 'LIVE_VIEWER' | 'LIVE_PUBLISHER', live: number, total = live) => ({
  current: { kind },
  usage: { LIVE: live, VIDEOCHAT: total - live },
  total,
});

describe('decideKindChange (K1 to K4)', () => {
  it('K1: the same kind writes nothing', () => {
    expect(decideKindChange(stateOf('LIVE_VIEWER', 240), 'LIVE_VIEWER', BUDGET)).toBe('same');
  });

  it('K2: going back to watching is always allowed, even with the budget passed', () => {
    expect(decideKindChange(stateOf('LIVE_PUBLISHER', 400), 'LIVE_VIEWER', BUDGET)).toBe('change');
  });

  it('K3: going on camera counts only the difference (4 units for 1)', () => {
    // 237 used of 240: the viewer's own unit is counted out, 3 more fit.
    expect(decideKindChange(stateOf('LIVE_VIEWER', 237), 'LIVE_PUBLISHER', BUDGET)).toBe('change');
  });

  it('K4: going on camera past the share of Live, or past the whole budget, is full', () => {
    expect(decideKindChange(stateOf('LIVE_VIEWER', 238), 'LIVE_PUBLISHER', BUDGET)).toBe('full');
    expect(decideKindChange(stateOf('LIVE_VIEWER', 100, 398), 'LIVE_PUBLISHER', BUDGET)).toBe(
      'full',
    );
  });
});
