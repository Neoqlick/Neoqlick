import { isRecorderEvent, type SfuEvent } from '../../common/sfu/sfu-event.js';
import type { SwipeLiveSfuPhase } from '../../generated/prisma/client.js';

/**
 * Pure rules of Swipe Live on the SFU (LiveKit). Only rows with `sfuRoom`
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
 * | W10| an `h_` identity that is not this Live's host joined| remove it                                        |
 * | W11| an identity with no attendance row joined           | remove it                                        |
 * | W12| kicked identity joined                              | remove it (the backstop of a kick)               |
 * | W13| identity of someone no longer allowed joined        | remove it (standing, block with the host)        |
 * | W14| allowed viewer joined                               | attendance connected                             |
 * | W15| host identity left (STARTING or ON_AIR)             | HOST_AWAY                                        |
 * | W16| host identity left, HOST_AWAY                        | no-op                                            |
 * | W17| viewer identity left                                | attendance not connected                         |
 * | W18| unknown identity left                               | no-op                                            |
 * | W25| the replaced session of an identity left (host or    | no-op: the newer session is in the room           |
 * |    | viewer: second tab, reconnect)                      |                                                  |
 * | W26| a guest's identity joined (allowed)                 | attendance connected; the guest's clock of 30 s  |
 * |    |                                                     | stops                                            |
 * | W27| a guest's identity left (not replaced)              | attendance not connected; the seat is KEPT and   |
 * |    |                                                     | the clock of 30 s starts (the turn goes on)      |
 * | W28| a guest published a track                           | no-op: it is never the host's track (no phase,   |
 * |    |                                                     | no `hostTrack`, no start notification)           |
 * | W19| host track published, STARTING or HOST_AWAY         | ON_AIR (recording will start here once built)    |
 * | W20| host track published, ON_AIR                        | no-op                                            |
 * | W21| a non-host identity published, and it is no guest   | stray: nobody publishes without an open turn; the |
 * |    | (a viewer, or an identity we do not know)           | caller reads the row again and demotes/removes   |
 * | W29| a viewer's identity joined able to publish          | stray, the same (a guest token used after the    |
 * |    |                                                     | turn ended)                                      |
 * | W30| the host's identity joined                          | the guests' permission on the host is repaired   |
 * | W22| room_finished while the row is LIVE                 | HOST_AWAY, everyone disconnected                 |
 * | W23| room_started                                        | adopt `sid` only                                 |
 * | W24| any other event (ingress, track_unpublished)       | no-op                                            |
 * | W31| a recorder (participant of kind EGRESS) joined,     | nothing is written (no seat, no attendance, not   |
 * |    | left or published: any kind of event of it          | removed, not a stray); the recording is synced    |
 * | W32| `egress_ended`                                      | the recording is synced (a new recorder is asked  |
 * |    |                                                     | for when none is in the room)                     |
 * | W33| the host's session or track, or the room itself     | the recording is synced besides what the row says |
 * |    | (started, finished), applied (not stale, not a      |                                                   |
 * |    | replaced session's leave)                           |                                                   |
 * | W4 | (also) a recorder joined after the end              | removed like any identity: harmless               |
 *
 * Time (`sfuTimeout`, run by the minute sweep):
 *
 * | T1 | STARTING for 60 s without a host track              | end `host-never-connected`                       |
 * | T2 | HOST_AWAY for 60 s                                  | end `host-left`                                  |
 * | T3 | ON_AIR, or a phase younger than 60 s                | nothing                                          |
 * | T4 | any time since the start, the host in the room       | nothing: a Live has no limit of duration         |
 * | T5 | the SFU silent for 5 min and the host's chat too    | end `host-left` (`SwipeLiveService.sweep`)       |
 * | T6 | the SFU answers but this room cannot be checked,    | the end of T1 or T2                              |
 * |    | STARTING or HOST_AWAY for 5 min                     |                                                  |
 *
 * Tokens (`SwipeLiveSfuService`; the service spec and the e2e cover each row):
 *
 * | K1 | start asks for the SFU, not configured              | 503 LIVE_UNAVAILABLE, no row                     |
 * | K2 | start asks for the SFU, createRoom fails            | row ended `sfu-error`, 503 LIVE_UNAVAILABLE      |
 * | K3 | start without the SFU                               | a mesh row, nothing here                         |
 * | K4 | host ticket                                         | room ensured, seat taken, the same `h_` identity |
 * |    |                                                     | every time, token 120 s                          |
 * | K5 | viewer ticket, not visible / kicked                 | 404 / 403                                        |
 * | K6 | viewer ticket, Live's share of the SFU budget full  | 503 LIVE_CAPACITY, nothing changed (no Live has  |
 * |    |                                                     | a viewer cap of its own)                         |
 * | K7 | viewer ticket, the person watches another Live      | removed from it, its seat released in the same   |
 * |    |                                                     | transaction as the new one is taken              |
 * | K8 | viewer ticket                                       | the person's `v_` identity in this Live (always  |
 * |    |                                                     | the same), subscribe only, hidden, no data       |
 * | K9 | kick (host)                                         | kickedAt, participant removed, WS                |
 * |    |                                                     | kicked; new tickets 403                          |
 * | K10| block between host and viewer, or standing lost     | the viewer is removed from the room              |
 * | K11| any end                                             | the room is deleted                              |
 * | K12| reconcile: LIVE row without a room                  | HOST_AWAY, attendance cleared                    |
 * | K13| reconcile: room without a LIVE row                  | the room is deleted                              |
 * | K14| start, the budget has no seat for the host          | row ended `sfu-error`, 503 LIVE_CAPACITY         |
 * | K15| reconcile: seats against the people in the room     | confirmed, or released when the person is gone;  |
 * |    |                                                     | the seats of who is there last longer again, and |
 * |    |                                                     | who is there without one takes it                |
 * | K16| reconcile: seats of no open Live or practice        | released, also while the SFU does not answer     |
 */

/** The host has this long to publish, and to come back after leaving. */
export const SFU_PHASE_GRACE_MS = 60_000;
/**
 * With the SFU silent nobody knows who is on air. A Live whose host is not on the chat either, for
 * this long, is over: a page gives up after a minute of trying.
 */
export const SFU_SILENCE_MS = 5 * 60 * 1000;
/**
 * A confirmed seat counts this long from the last time the person was seen in the room. The
 * reconcile renews it every minute, so a Live of any length keeps its seats.
 */
export const SFU_SEAT_HOLD_MS = 4 * 60 * 60 * 1000;
/** Webhook event ids are kept this long for idempotency. */
export const SFU_EVENT_KEEP_MS = 24 * 60 * 60 * 1000;
/** Attendance of a Live that ended is kept this long for the reports. */
export const SFU_ATTENDANCE_KEEP_MS = 30 * 60 * 1000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Our rooms are named with the Live's id; anything else on the SFU is not ours. */
export const isSfuRoomName = (name: string): boolean => UUID.test(name);

export const isHostIdentity = (identity: string): boolean => identity.startsWith('h_');

export interface SfuStreamState {
  /** A practice has its room and its host like a Live on air: the events are read the same. */
  status: 'LIVE' | 'PRACTICE' | 'ENDED' | 'ENDED_BY_TEAM';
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
  /** `GUEST` while the person is on camera next to the host. */
  role?: 'VIEWER' | 'GUEST' | 'MODERATOR';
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
  /** The host's own track was published: the Live is on air with a picture (it may be announced). */
  hostTrack?: true;
  /** A guest's media session joined or left: the turn's clock of 30 seconds stops or starts. */
  guestMedia?: 'joined' | 'left';
  /** Somebody who is no guest publishes or may publish: their turn is read again, and they are demoted. */
  stray?: true;
  /** The host's own session joined: it may have a token from before the first guest. */
  hostJoined?: true;
  /** The recorder is the one this event is about: nothing else is written for it. */
  recorder?: true;
  /** What the recording depends on may have changed: `syncRecording` reads the room again. */
  syncRecording?: true;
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
  const decision = decideCore(stream, attendance, allowed, event);
  if (decision.ignored) return decision;
  // What the recording reads: the host's session and tracks, the room itself, the recorder, its end.
  const recording =
    decision.recorder ||
    decision.stampStream ||
    decision.hostTrack ||
    decision.hostJoined ||
    decision.phase !== undefined ||
    event.kind === 'egress_ended';
  return recording ? { ...decision, syncRecording: true } : decision;
}

function decideCore(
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

  if (stream.status !== 'LIVE' && stream.status !== 'PRACTICE') {
    if (event.kind === 'participant_joined' && event.identity) return { removeIdentity: true };
    if (event.kind === 'room_started') return { deleteRoom: true };
    return ignore('ended');
  }

  // The recorder is never a viewer, a stranger or a stray: it has no row and holds no seat (W31, W32).
  if (isRecorderEvent(event)) return { ...decision, recorder: true };
  if (event.kind === 'egress_ended') return decision;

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
          hostJoined: true,
          ...(stream.phase === 'HOST_AWAY' ? { phase: 'ON_AIR' as const } : {}),
        };
      }
      if (!attendance) return { ...decision, removeIdentity: true };
      if (attendance.kickedAt || !allowed) return { ...decision, removeIdentity: true };
      return {
        ...decision,
        attendance: { connected: true },
        stampIdentity: true,
        ...(attendance.role === 'GUEST' ? { guestMedia: 'joined' as const } : {}),
        ...(attendance.role !== 'GUEST' && event.canPublish ? { stray: true as const } : {}),
      };
    }
    case 'participant_left': {
      if (!event.identity) return ignore('noop');
      // W25: not stamped either, or it could make the newer session's events look old.
      if (event.replaced) return decision.adopt ? decision : ignore('noop');
      if (isHost) {
        return {
          ...decision,
          stampStream: true,
          ...(stream.phase === 'HOST_AWAY' ? {} : { phase: 'HOST_AWAY' as const }),
        };
      }
      if (!attendance) return decision.adopt ? decision : ignore('noop');
      return {
        ...decision,
        attendance: { connected: false },
        stampIdentity: true,
        ...(attendance.role === 'GUEST' ? { guestMedia: 'left' as const } : {}),
      };
    }
    case 'track_published': {
      if (!isHost) {
        // A guest's track is never the host's; anybody else's is a stray (W21).
        return attendance?.role === 'GUEST'
          ? decision.adopt
            ? decision
            : ignore('noop')
          : { ...decision, stray: true };
      }
      if (stream.phase === 'ON_AIR') return { ...decision, stampStream: true, hostTrack: true };
      return { ...decision, stampStream: true, phase: 'ON_AIR', hostTrack: true };
    }
    default:
      return decision.adopt ? decision : ignore('unhandled');
  }
}

/** The end the clock asks for (table T1 and T2): `null` while the host is within the grace. */
export function sfuTimeout(
  state: { phase: SwipeLiveSfuPhase | null; phaseAt: Date | null },
  now: Date,
  grace = SFU_PHASE_GRACE_MS,
): 'host-never-connected' | 'host-left' | null {
  if (!state.phase || !state.phaseAt) return null;
  if (now.getTime() - state.phaseAt.getTime() < grace) return null;
  if (state.phase === 'STARTING') return 'host-never-connected';
  if (state.phase === 'HOST_AWAY') return 'host-left';
  return null;
}
