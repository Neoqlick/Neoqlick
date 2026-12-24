import type { SfuSeatKind } from '../../generated/prisma/client.js';

/**
 * Pure rules of the SFU's one capacity budget.
 *
 * CASE TABLE (each row has a unit test in sfu-capacity.rules.spec.ts; the admission under
 * concurrency has an e2e test in test/sfu-seats.e2e-spec.ts)
 *
 * | #  | Request                                                       | Outcome                            |
 * |----|---------------------------------------------------------------|------------------------------------|
 * | C1 | the identity holds a live seat in that room                   | rejoin: refreshed, never refused   |
 * | C2 | no seat, the whole budget has room                            | admitted, units of the kind        |
 * | C3 | no seat, the whole budget would be passed                     | full                               |
 * | C4 | a Live seat would pass Live's 60% share                       | full                               |
 * | C5 | a Videochat seat would pass Videochat's 80% share             | full                               |
 * | C6 | the seat was released, or expired unused                      | counts as a new one (C2 to C5)     |
 * | C7 | Live is at its share and Videochat is not full                | Videochat is admitted (no starving)|
 * | C8 | Videochat is at its share and Live is not full                | Live is admitted (a host can go on)|
 *
 * A seat is "live" when it is not released and not expired. A participant of a call costs 3
 * units like a Videochat one and counts inside Videochat's share (both are 1:1 video): a new kind
 * is a compile error in the two tables below until it is placed.
 */
export type SfuShare = 'LIVE' | 'VIDEOCHAT';

/** Units of about 0.5 Mbps: a Videochat or call participant 3, a Live viewer 1, a Live host or guest 4. */
export const SFU_SEAT_UNITS: Record<SfuSeatKind, number> = {
  VIDEOCHAT: 3,
  LIVE_VIEWER: 1,
  LIVE_PUBLISHER: 4,
  CALL: 3,
};

/** Which share of the budget a kind counts in. */
export const SFU_SEAT_SHARE: Record<SfuSeatKind, SfuShare> = {
  VIDEOCHAT: 'VIDEOCHAT',
  LIVE_VIEWER: 'LIVE',
  LIVE_PUBLISHER: 'LIVE',
  CALL: 'VIDEOCHAT',
};

/** The most each share may use, as a percentage of the budget. */
export const SFU_SHARE_PERCENT: Record<SfuShare, number> = { LIVE: 60, VIDEOCHAT: 80 };

/** A token's seat lives this long past the token's own 120 s. */
export const SFU_SEAT_MARGIN_MS = 30_000;

export const shareLimit = (share: SfuShare, budget: number): number =>
  Math.floor((budget * SFU_SHARE_PERCENT[share]) / 100);

export interface SfuAdmissionState {
  /** The seat of this identity in this room, if there is a row. */
  existing: { releasedAt: Date | null; expiresAt: Date } | null;
  /** Units held by live seats, by share, and in all. */
  usage: Record<SfuShare, number>;
  total: number;
}

/** C1 to C8: what one request does. */
export function decideAdmission(
  state: SfuAdmissionState,
  kind: SfuSeatKind,
  budget: number,
  now: Date,
): 'rejoin' | 'admit' | 'full' {
  const { existing } = state;
  if (existing && existing.releasedAt === null && existing.expiresAt.getTime() > now.getTime()) {
    return 'rejoin';
  }
  const units = SFU_SEAT_UNITS[kind];
  const share = SFU_SEAT_SHARE[kind];
  if (state.total + units > budget) return 'full';
  if (state.usage[share] + units > shareLimit(share, budget)) return 'full';
  return 'admit';
}

export interface SfuKindChangeState {
  /** The seat that changes kind: live (not released, not expired), with the kind and units it holds. */
  current: { kind: SfuSeatKind };
  /** Units held by live seats, by share, and in all, with the seat that changes counted in. */
  usage: Record<SfuShare, number>;
  total: number;
}

/**
 * K1 to K4: a live seat changes kind (a viewer who goes on camera, a guest who goes back).
 *
 * | #  | Change                                                          | Outcome                   |
 * |----|-----------------------------------------------------------------|---------------------------|
 * | K1 | the same kind                                                   | same: nothing is written  |
 * | K2 | a kind that takes fewer units (a guest goes back to watching)   | change: always, a person  |
 * |    |                                                                 | is never kept on camera   |
 * |    |                                                                 | by a full budget          |
 * | K3 | a kind that takes more, the whole budget has room for the rest  | change                    |
 * | K4 | a kind that takes more and the whole budget, or the share of    | full: nothing changes     |
 * |    | the new kind, would be passed                                   |                           |
 *
 * The seat's own units are counted out before the new kind is counted in, so a change between kinds
 * of one share is decided by the difference only.
 */
export function decideKindChange(
  state: SfuKindChangeState,
  to: SfuSeatKind,
  budget: number,
): 'same' | 'change' | 'full' {
  const from = state.current.kind;
  if (from === to) return 'same';
  const fromUnits = SFU_SEAT_UNITS[from];
  const toUnits = SFU_SEAT_UNITS[to];
  if (toUnits <= fromUnits) return 'change';
  const usage = { ...state.usage };
  usage[SFU_SEAT_SHARE[from]] -= fromUnits;
  if (state.total - fromUnits + toUnits > budget) return 'full';
  if (usage[SFU_SEAT_SHARE[to]] + toUnits > shareLimit(SFU_SEAT_SHARE[to], budget)) return 'full';
  return 'change';
}
