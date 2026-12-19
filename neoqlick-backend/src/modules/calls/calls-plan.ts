import type { AdultCallEnd } from '../../generated/prisma/client.js';
import type { CallEndedReason } from './calls-streams.js';
import type { CallDecision, CallEvent, CallRole } from './calls.rules.js';

/** One event for one side of a call: the page of that person, on their open streams. */
export type PlannedEvent =
  { to: CallRole; kind: 'accepted' } | { to: CallRole; kind: 'ended'; reason: CallEndedReason };

/**
 * The coarse reason a page is told. `blocked`, `suspended` and `not-rung` do not exist here and
 * nobody is told who ended a call: a block and a suspension are one generic `ended`, as a hang-up is.
 */
export function coarseReason(reason: AdultCallEnd): CallEndedReason {
  switch (reason) {
    case 'CANCELLED':
      return 'cancelled';
    case 'MISSED':
      return 'missed';
    case 'FAILED':
      return 'failed';
    default:
      return 'ended';
  }
}

/**
 * Which pages are told what after a transition, from the decision and not from the reason alone.
 * The caller of a call that was declined, never rung, or blocked or left by the callee is told nothing
 * until the ring is over (or their own cancel, or their own block or suspension, which end their
 * screen at once), so no event shows the cause; the
 * callee of a call that was never rung is told nothing at all, because they never saw it.
 */
export function planEvents(decision: CallDecision, event: CallEvent): PlannedEvent[] {
  if (decision.outcome === 'close-caller-view') {
    // The hidden kinds: only the caller's screen ends. A block or a suspension ends it as it would
    // a rung call (`ended`); their cancel says `cancelled`, the timer `missed`.
    const reason: CallEndedReason =
      decision.notifyCaller === 'ended'
        ? 'ended'
        : event.type === 'CANCEL'
          ? 'cancelled'
          : 'missed';
    return [{ to: 'CALLER', kind: 'ended', reason }];
  }
  if (decision.outcome !== 'apply') return [];
  const { patch } = decision;
  if (patch.state === 'ACTIVE') {
    // The caller joins; the callee's other pages stop ringing.
    return [
      { to: 'CALLER', kind: 'accepted' },
      { to: 'CALLEE', kind: 'ended', reason: 'ended' },
    ];
  }
  if (patch.endReason === 'DECLINED') {
    // The callee's other pages stop ringing; the caller learns nothing before the ring is over.
    return [{ to: 'CALLEE', kind: 'ended', reason: 'ended' }];
  }
  if (
    patch.answeredAt === null &&
    (patch.endReason === 'BLOCKED' ||
      patch.endReason === 'SUSPENDED' ||
      patch.endReason === 'TIE_ENDED') &&
    decision.actor
  ) {
    // During the ring a block or a lost standing is silent to the other person. The callee's own
    // pages stop ringing; if the caller is the one, their screen ends and the callee's ring stops as
    // a cancel stops it. If the callee is the one, the caller is told nothing: their ring runs out
    // as a declined one does.
    return decision.actor === 'CALLER'
      ? [
          { to: 'CALLER', kind: 'ended', reason: 'ended' },
          { to: 'CALLEE', kind: 'ended', reason: 'cancelled' },
        ]
      : [{ to: 'CALLEE', kind: 'ended', reason: 'ended' }];
  }
  const reason = coarseReason(patch.endReason ?? 'FAILED');
  return [
    { to: 'CALLER', kind: 'ended', reason },
    { to: 'CALLEE', kind: 'ended', reason },
  ];
}
