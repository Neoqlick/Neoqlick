import type { WebhookEvent } from 'livekit-server-sdk';

/** Lifetime of an SFU token, in seconds. */
export const SFU_TOKEN_TTL_SECONDS = 120;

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
  /** The room's name. */
  room: string;
  sid: string;
  /** When that room was created (0 when the event does not say). */
  roomCreatedAt: Date;
  identity: string | null;
  /**
   * A `participant_left` of a session that a newer one of the same identity replaced (a second tab, a
   * reconnect before the old session timed out): the person is still in the room.
   */
  replaced: boolean;
  /** The participant's permission to publish when the event was sent (joins and published tracks). */
  canPublish?: boolean;
  /** The event's own time (seconds resolution). */
  at: Date;
}

/** When a room was created: milliseconds when LiveKit says them, else whole seconds. */
export function roomCreatedAt(room?: { creationTime?: bigint; creationTimeMs?: bigint }): Date {
  const ms = Number(room?.creationTimeMs ?? 0n);
  return new Date(ms > 0 ? ms : Number(room?.creationTime ?? 0n) * 1000);
}

/** `livekit.DisconnectReason.DUPLICATE_IDENTITY` of the protocol, which the server SDK does not export. */
const DUPLICATE_IDENTITY = 2;

const KINDS: Record<string, SfuEventKind> = {
  room_started: 'room_started',
  room_finished: 'room_finished',
  participant_joined: 'participant_joined',
  participant_left: 'participant_left',
  track_published: 'track_published',
};

/** A LiveKit event, reduced to what the rules read. Times come in seconds. */
export function toSfuEvent(event: WebhookEvent): SfuEvent {
  return {
    id: event.id,
    kind: KINDS[event.event] ?? 'other',
    room: event.room?.name ?? '',
    sid: event.room?.sid ?? '',
    roomCreatedAt: roomCreatedAt(event.room),
    identity: event.participant?.identity || null,
    replaced: event.participant?.disconnectReason === DUPLICATE_IDENTITY,
    canPublish: event.participant?.permission?.canPublish === true,
    at: new Date(Number(event.createdAt) * 1000),
  };
}

/** Whose room it is, by its name: `vc_` a 1:1 video chat, `vg_` a group, `ac_` a call, else a Live. */
export type SfuRoomKind = 'VIDEOCHAT_PAIR' | 'VIDEOCHAT_GROUP' | 'CALL' | 'LIVE';

export const SFU_ROOM_PREFIX = {
  VIDEOCHAT_PAIR: 'vc_',
  VIDEOCHAT_GROUP: 'vg_',
  CALL: 'ac_',
} as const;

export function sfuRoomKind(room: string): SfuRoomKind {
  if (room.startsWith(SFU_ROOM_PREFIX.VIDEOCHAT_PAIR)) return 'VIDEOCHAT_PAIR';
  if (room.startsWith(SFU_ROOM_PREFIX.VIDEOCHAT_GROUP)) return 'VIDEOCHAT_GROUP';
  if (room.startsWith(SFU_ROOM_PREFIX.CALL)) return 'CALL';
  return 'LIVE';
}
