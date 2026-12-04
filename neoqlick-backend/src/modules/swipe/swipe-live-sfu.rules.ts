import { randomBytes } from 'node:crypto';
import type { SwipeLiveSfuPhase } from '../../generated/prisma/client.js';

/**
 * Pure rules of Swipe Live on the SFU (LiveKit, architecture 6.2.1.17). Only rows with `sfuRoom`
 * come here; rows without it keep the mesh rules of `swipe-live.rules.ts`.
 *
 * CASE TABLE (written before the code; every row has a unit test in swipe-live-sfu.rules.spec.ts
 * or swipe-live-sfu.service.spec.ts, and the webhook rows an e2e test in swipe-live-sfu.e2e-spec.ts)
 *
 * Webhook (`decideSfuEvent`). Events are idempotent by id (the repository), ordered by `createdAt`
 * (a participant event older than the last one applied for that identity, or a room or host event
 * older than the last applied for the stream, is ignored) and tied to a room `sid`.
 *
 * | #  | Row / event                                         | Outcome                                          |
 * |----|-----------------------------------------------------|--------------------------------------------------|
 * | W1 | no row, or a row without `sfuRoom`                  | ignore                                           |
 * | W2 | event of a room older than the stored `sid`         | ignore                                           |
 * | W3 | event of a newer room (recreated)                   | adopt its `sid`, mark everyone disconnected      |
 * | W4 | ENDED row, participant_joined                       | remove the identity (late join)                  |
 * | W5 | ENDED row, room_started                             | delete the room                                  |
 * | W6 | ENDED row, anything else                            | no-op                                            |
 * | W7 | stale event (older than the last applied)           | ignore                                           |
 * | W8 | host identity joined, HOST_AWAY                     | ON_AIR                                           |
 * | W9 | host identity joined, STARTING or ON_AIR            | no phase change                                  |
 * | W10| another `h_` identity joined (host token replaced)  | remove it                                        |
 * | W11| unknown identity joined (overwritten by a 2nd token)| remove it                                        |
 * | W12| kicked identity joined                              | remove it (the backstop of a kick)               |
 * | W13| identity of someone no longer allowed joined        | remove it (standing, block with the host)        |
 * | W14| allowed viewer joined                               | attendance connected                             |
 * | W15| host identity left (STARTING or ON_AIR)             | HOST_AWAY                                        |
 * | W16| host identity left, HOST_AWAY                        | no-op                                            |
 * | W17| viewer identity left                                | attendance not connected                         |
 * | W18| unknown identity left                               | no-op                                            |
 * | W19| host track published, STARTING or HOST_AWAY         | ON_AIR (recording starts here from RT9)          |
 * | W20| host track published, ON_AIR                        | no-op                                            |
 * | W21| a non-host identity published                       | no-op                                            |
 * | W22| room_finished while the row is LIVE                 | HOST_AWAY, everyone disconnected                 |
 * | W23| room_started                                        | adopt `sid` only                                 |
 * | W24| any other event (egress, ingress, track_unpublished)| no-op                                            |
 *
 * Time (`sfuTimeout`, run by the minute sweep):
 *
 * | T1 | STARTING for 60 s without a host track              | end `host-never-connected`                       |
 * | T2 | HOST_AWAY for 60 s                                  | end `host-left`                                  |
 * | T3 | ON_AIR, or a phase younger than 60 s                | nothing                                          |
 * | T4 | 4 hours since the start                             | end `time-limit` (the existing sweep)            |
 *
 * Tokens (`SwipeLiveSfuService`; the service spec and the e2e cover each row):
 *
 * | K1 | start asks for the SFU, not configured              | 503 LIVE_UNAVAILABLE, no row                     |
 * | K2 | start asks for the SFU, createRoom fails            | row ended `sfu-error`, 503 LIVE_UNAVAILABLE      |
 * | K3 | start without the SFU                               | a mesh row, nothing here                         |
 * | K4 | host ticket                                         | room ensured, new `h_` identity, the old host    |
 * |    |                                                     | identity removed (token revoked), token 120 s    |
 * | K5 | viewer ticket, not visible / kicked                 | 404 / 403                                        |
 * | K6 | viewer ticket, viewers at LIVE_MAX_VIEWERS_TOTAL    | 503 LIVE_CAPACITY (counted under a lock)         |
 * | K7 | viewer ticket, the person has another identity      | the old one is removed (same Live or another)    |
 * | K8 | viewer ticket                                       | `v_` identity, subscribe only, hidden, no data   |
 * | K9 | kick (host)                                         | kickedAt, participant removed and revoked, WS    |
 * |    |                                                     | kicked; new tickets 403                          |
 * | K10| block between host and viewer, or standing lost     | the viewer is removed from the room              |
 * | K11| any end                                             | the room is deleted                              |
 * | K12| reconcile: LIVE row without a room                  | HOST_AWAY, attendance cleared                    |
 * | K13| reconcile: room without a LIVE row                  | the room is deleted                              |
 */

/** The host has this long to publish, and to come back after leaving. */
export const SFU_PHASE_GRACE_MS = 60_000;
/** An SFU Live lasts up to 4 hours (a mesh Live up to 2). */
export const SFU_MAX_DURATION_MS = 4 * 60 * 60 * 1000;
/** Lifetime of an SFU token. */
export const SFU_TOKEN_TTL_SECONDS = 120;
/** A token issued this recently and not yet joined still takes a slot of the capacity. */
export const SFU_PENDING_JOIN_MS = SFU_TOKEN_TTL_SECONDS * 1000;
/** Webhook event ids are kept this long for idempotency. */
export const SFU_EVENT_KEEP_MS = 24 * 60 * 60 * 1000;
/** Attendance of a Live that ended is kept this long for the reports. */
export const SFU_ATTENDANCE_KEEP_MS = 30 * 60 * 1000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Our rooms are named with the Live's id; anything else on the SFU is not ours. */
export const isSfuRoomName = (name: string): boolean => UUID.test(name);

export const newHostIdentity = (): string => `h_${randomBytes(12).toString('base64url')}`;
export const newViewerIdentity = (): string => `v_${randomBytes(12).toString('base64url')}`;
export const isHostIdentity = (identity: string): boolean => identity.startsWith('h_');

export type SfuEventKind =
  | 'room_started'
  | 'room_finished'
  | 'participant_joined'
  | 'participant_left'
  | 'track_published'
  | 'other';

/** A LiveKit webhook event reduced to what the rules need. */
export interface SfuEvent {
  id: string;
  kind: SfuEventKind;
  /** The room's name (the Live's id). */
  room: string;
  sid: string;
  /** When that room was created (0 when the event does not say). */
  roomCreatedAt: Date;
  identity: string | null;
  /** The event's own time (seconds resolution). */
  at: Date;
}

export interface SfuStreamState {
  status: 'LIVE' | 'ENDED' | 'ENDED_BY_TEAM';
  sfuRoom: string | null;
  sfuSid: string | null;
  sfuSidAt: Date | null;
  hostIdentity: string | null;
  phase: SwipeLiveSfuPhase | null;
  phaseAt: Date | null;
  eventAt: Date | null;
}

export interface SfuAttendanceState {
  kickedAt: Date | null;
  eventAt: Date | null;
}

export interface SfuDecision {
  /** Why nothing is written, when nothing is. */
  ignored?: 'no-room' | 'older-room' | 'stale' | 'ended' | 'unhandled' | 'noop';
  /** Store this `sid`; when `reset` the room was recreated, so everyone is marked disconnected. */
  adopt?: { sid: string; at: Date; reset: boolean };
  phase?: SwipeLiveSfuPhase;
  /** The identity's attendance row: connected or not. */
  attendance?: { connected: boolean };
  /** The event's time, to store as the last applied for the host or the room (`stream`) or the identity. */
  stampStream?: boolean;
  stampIdentity?: boolean;
  /** Take the identity out of the room. */
  removeIdentity?: boolean;
  /** Delete the whole room. */
  deleteRoom?: boolean;
  /** Everyone in the room is gone (the room finished). */
  disconnectAll?: boolean;
}

const ignore = (ignored: NonNullable<SfuDecision['ignored']>): SfuDecision => ({ ignored });

/**
 * What one webhook event does to a Live on the SFU (table W1 to W24). `attendance` is the row of the
 * event's identity in this Live (null: unknown identity); `allowed` whether that person may still
 * be in the room (standing, no block with the host).
 */
export function decideSfuEvent(
  stream: SfuStreamState | null,
  attendance: SfuAttendanceState | null,
  allowed: boolean,
  event: SfuEvent,
): SfuDecision {
  if (!stream || !stream.sfuRoom) return ignore('no-room');

  const decision: SfuDecision = {};
  // Which room: events of an older room than the one stored are ignored, a newer one is adopted.
  if (event.sid) {
    const storedAt = stream.sfuSidAt?.getTime() ?? null;
    if (stream.sfuSid && stream.sfuSid !== event.sid) {
      if (storedAt !== null && event.roomCreatedAt.getTime() <= storedAt) {
        return ignore('older-room');
      }
      decision.adopt = { sid: event.sid, at: event.roomCreatedAt, reset: true };
    } else if (!stream.sfuSid) {
      decision.adopt = { sid: event.sid, at: event.roomCreatedAt, reset: false };
    }
  }

  if (stream.status !== 'LIVE') {
    if (event.kind === 'participant_joined' && event.identity) return { removeIdentity: true };
    if (event.kind === 'room_started') return { deleteRoom: true };
    return ignore('ended');
  }

  const isHost = event.identity !== null && event.identity === stream.hostIdentity;
  const hostLevel = event.kind === 'room_started' || event.kind === 'room_finished' || isHost;
  if (hostLevel && stream.eventAt && event.at.getTime() < stream.eventAt.getTime()) {
    return ignore('stale');
  }
  if (
    !hostLevel &&
    event.identity &&
    attendance?.eventAt &&
    event.at.getTime() < attendance.eventAt.getTime()
  ) {
    return ignore('stale');
  }

  switch (event.kind) {
    case 'room_started':
      return { ...decision, stampStream: true };
    case 'room_finished':
      return {
        ...decision,
        stampStream: true,
        disconnectAll: true,
        ...(stream.phase === 'HOST_AWAY' ? {} : { phase: 'HOST_AWAY' as const }),
      };
    case 'participant_joined': {
      const identity = event.identity;
      if (!identity) return ignore('noop');
      if (isHost) {
        return {
          ...decision,
          stampStream: true,
          ...(stream.phase === 'HOST_AWAY' ? { phase: 'ON_AIR' as const } : {}),
        };
      }
      if (!attendance) return { ...decision, removeIdentity: true };
      if (attendance.kickedAt || !allowed) return { ...decision, removeIdentity: true };
      return { ...decision, attendance: { connected: true }, stampIdentity: true };
    }
    case 'participant_left': {
      if (!event.identity) return ignore('noop');
      if (isHost) {
        return {
          ...decision,
          stampStream: true,
          ...(stream.phase === 'HOST_AWAY' ? {} : { phase: 'HOST_AWAY' as const }),
        };
      }
      if (!attendance) return decision.adopt ? decision : ignore('noop');
      return { ...decision, attendance: { connected: false }, stampIdentity: true };
    }
    case 'track_published': {
      if (!isHost) return decision.adopt ? decision : ignore('noop');
      if (stream.phase === 'ON_AIR') return { ...decision, stampStream: true };
      return { ...decision, stampStream: true, phase: 'ON_AIR' };
    }
    default:
      return decision.adopt ? decision : ignore('unhandled');
  }
}

/** The end the clock asks for (table T1 and T2): `null` while the host is within the grace. */
export function sfuTimeout(
  state: { phase: SwipeLiveSfuPhase | null; phaseAt: Date | null },
  now: Date,
): 'host-never-connected' | 'host-left' | null {
  if (!state.phase || !state.phaseAt) return null;
  if (now.getTime() - state.phaseAt.getTime() < SFU_PHASE_GRACE_MS) return null;
  if (state.phase === 'STARTING') return 'host-never-connected';
  if (state.phase === 'HOST_AWAY') return 'host-left';
  return null;
}

/** Capacity (K6): whether one more viewer fits. */
export const sfuHasRoom = (viewersNow: number, cap: number): boolean => viewersNow < cap;
