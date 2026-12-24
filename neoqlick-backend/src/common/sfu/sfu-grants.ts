import { TrackSource, type ParticipantPermission, type VideoGrant } from 'livekit-server-sdk';

/** The camera and the microphone: the only sources anybody publishes (never the screen). */
const CAMERA_AND_MICROPHONE = [TrackSource.CAMERA, TrackSource.MICROPHONE];

/**
 * What each kind of token may do, in one place. No grant has `canRecord` or a recorder flag, none
 * lets the person publish data or change its own metadata.
 */
export const sfuGrants = {
  /** A Live's host: publishes, does not subscribe (until guests exist). */
  liveHost: (room: string): VideoGrant => ({
    roomJoin: true,
    room,
    canPublish: true,
    canPublishSources: CAMERA_AND_MICROPHONE,
    canSubscribe: false,
    canPublishData: false,
    canUpdateOwnMetadata: false,
  }),
  /** A Live's host once guests exist: as the host's, and it hears and sees them. */
  liveHostWithGuests: (room: string): VideoGrant => ({
    roomJoin: true,
    room,
    canPublish: true,
    canPublishSources: CAMERA_AND_MICROPHONE,
    canSubscribe: true,
    canPublishData: false,
    canUpdateOwnMetadata: false,
  }),
  /** A Live's guest: camera and microphone, hears and sees the others, shown to them (not hidden). */
  liveGuest: (room: string): VideoGrant => ({
    roomJoin: true,
    room,
    canPublish: true,
    canPublishSources: CAMERA_AND_MICROPHONE,
    canSubscribe: true,
    canPublishData: false,
    canUpdateOwnMetadata: false,
    hidden: false,
  }),
  /** A Live's viewer: subscribes only, hidden. */
  liveViewer: (room: string): VideoGrant => ({
    roomJoin: true,
    room,
    canPublish: false,
    canSubscribe: true,
    canPublishData: false,
    hidden: true,
  }),
  /** A person of a 1:1 call or of a group: publishes camera and microphone, subscribes, not hidden. */
  participant: (room: string): VideoGrant => ({
    roomJoin: true,
    room,
    canPublish: true,
    canPublishSources: CAMERA_AND_MICROPHONE,
    canSubscribe: true,
    canPublishData: false,
    canUpdateOwnMetadata: false,
    hidden: false,
  }),
};

/**
 * What `updateParticipant` sets on a person already in a Live's room. LiveKit replaces the whole
 * permission, so each one says everything (the sources, hidden, data): a field left out would be
 * reset. The same shape as the tokens' grants above.
 */
export const sfuPermissions = {
  liveGuest: (): Partial<ParticipantPermission> => ({
    canPublish: true,
    canPublishSources: CAMERA_AND_MICROPHONE,
    canSubscribe: true,
    canPublishData: false,
    canUpdateMetadata: false,
    hidden: false,
  }),
  liveViewer: (): Partial<ParticipantPermission> => ({
    canPublish: false,
    canPublishSources: [],
    canSubscribe: true,
    canPublishData: false,
    canUpdateMetadata: false,
    hidden: true,
  }),
  /** The host, who hears the guests from the first one on (and keeps doing so). */
  liveHostWithGuests: (): Partial<ParticipantPermission> => ({
    canPublish: true,
    canPublishSources: CAMERA_AND_MICROPHONE,
    canSubscribe: true,
    canPublishData: false,
    canUpdateMetadata: false,
    hidden: false,
  }),
};

export type SfuGrantKind = keyof typeof sfuGrants;
