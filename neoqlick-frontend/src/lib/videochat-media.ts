/**
 * The media of a Videochat group call: one LiveKit room of up to four people, `vg_<group id>`,
 * reached with the 120 second token that `group` (or `media-token`) carries. Each person sends one
 * picture at the group's caps (360p, 15 fps, 300 kbps, simulcast) and a voice, once, whatever the
 * number of people; each tile takes the layer its size needs. The room code is a Live's and a call's
 * ("lib/live-media"); what differs is who is who: a tile belongs to the member whose SFU identity
 * the server's `group-state` names, never to whoever is first. A 1:1 call is `joinCall`.
 */
import { AudioPresets, ConnectionQuality, Room, RoomEvent } from 'livekit-client';
import {
  openRoom,
  playback,
  publisher,
  type LiveMediaAccess,
  type LiveMediaLoss,
  type LiveMediaPerson,
  type LiveSource,
  type Profile,
} from './live-media';

/** The layers of a group: the top one at the caps below, and one small one for a weak network. */
export function groupProfile(): Profile {
  return {
    // The longest side of the top layer: 480x360, the 360p of a 4:3 camera (and 360x480 upright).
    topHeight: 480,
    encoding: { maxBitrate: 300_000, maxFramerate: 15 },
    layers: [{ width: 240, height: 180, maxBitrate: 90_000, maxFramerate: 15 }],
    audio: { preset: AudioPresets.speech, dtx: true, red: false },
  };
}

/** What a group's page draws in: the element of each tile and who sits where. */
export type GroupView = {
  /** The element of a place (a number the page gave a member); null while it is not on screen. */
  video: (slot: number) => HTMLVideoElement | null;
  /** The place of an SFU identity: the member `group-state` says it is, or null (nobody's tile). */
  seatOf: (identity: string) => number | null;
};

export type GroupMediaEvents = {
  /** `live`: this page is in the room and healthy. `reconnecting`: the room is healing by itself. */
  onState: (state: 'live' | 'reconnecting') => void;
  /** The room is over for this page: the caller asks for a new token, or gives up. */
  onLost: (why: LiveMediaLoss) => void;
  /** Who is in the room with a place, and whether their picture arrives, when that changes. */
  onPeople: (people: LiveMediaPerson[]) => void;
  /** The browser refused to play with sound: the pictures play muted until a tap. */
  onSoundBlocked: () => void;
  /** This page's own side of the connection is poor or lost (`true`), or good again (`false`). */
  onQuality?: (poor: boolean) => void;
};

export type GroupMedia = {
  /** The elements or the identities changed: draw what is there now. */
  sync: () => void;
  /** Plays everybody's sound: called inside the tap that asks for it. */
  unmute: () => void;
  replaceVideo: (track: MediaStreamTrack) => Promise<void>;
  replaceAudio: (track: MediaStreamTrack) => Promise<void>;
  /** Turns off, or on again, what `isOff` says now. */
  applyOff: () => Promise<void>;
  /** Leaves the room. The page's own tracks are the page's: they are not stopped here. */
  close: () => void;
};

/** Joins a group's room: the others' pictures and sound in their tiles, the page's own out. */
export function joinGroup(
  access: LiveMediaAccess,
  view: GroupView,
  source: LiveSource,
  events: GroupMediaEvents,
  onError: (error: unknown) => void,
): GroupMedia {
  const room = new Room({ adaptiveStream: true, dynacast: true, stopLocalTrackOnUnpublish: false });
  let connected = false;
  const session = openRoom(
    room,
    access,
    { onState: () => undefined, onLost: events.onLost },
    onError,
  );
  const settle = () => {
    if (!session.over && connected) events.onState('live');
  };
  /** The places that hold somebody, to give their sound back inside a tap. */
  let seated: number[] = [];
  const sound = playback(
    room,
    { video: view.video },
    {
      onState: () => undefined,
      onLost: events.onLost,
      onPeople: (people) => {
        seated = people.map((person) => person.slot);
        events.onPeople(people);
      },
      onSoundBlocked: events.onSoundBlocked,
    },
    (identity) => view.seatOf(identity),
    true,
  );
  const cast = publisher(room, session, source, groupProfile(), onError, settle);

  room.on(RoomEvent.Reconnecting, () => {
    if (!session.over) events.onState('reconnecting');
  });
  room.on(RoomEvent.Reconnected, settle);
  room.on(RoomEvent.ConnectionQualityChanged, (quality, participant) => {
    if (session.over || !participant.isLocal) return;
    events.onQuality?.(quality === ConnectionQuality.Poor || quality === ConnectionQuality.Lost);
  });
  void session.connect(async () => {
    connected = true;
    sound.play();
    settle();
    await cast.publish();
  });

  return {
    sync() {
      if (!session.over) sound.play();
    },
    unmute() {
      // Inside the tap itself: a browser that refused sound allows it only from a gesture.
      for (const slot of seated) {
        const element = view.video(slot);
        if (!element) continue;
        element.muted = false;
        void element.play?.()?.catch(() => undefined);
      }
      if (!session.over) sound.play();
    },
    replaceVideo: cast.replaceVideo,
    replaceAudio: cast.replaceAudio,
    applyOff: cast.applyOff,
    close() {
      sound.close();
      session.close();
      void cast.stop();
    },
  };
}
