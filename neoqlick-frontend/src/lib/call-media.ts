/**
 * The media of a 1:1 video call: a LiveKit room of two, `ac_<call id>`, reached with the 120 second
 * token of `POST /calls/:id/token`. The same room code as a Live's ("lib/live-media"): its room
 * session, the playback of the other person's picture and sound, and the sending of the page's own
 * camera and microphone. What differs is who has a place (the one other person), what is sent (the
 * 1:1 caps of Videochat: 640x480, 24 fps, 800 kbps, 500 on a phone, Opus in mono with DTX) and
 * what the page is told (whether the other person is here and shows a picture).
 */
import { AudioPresets, ConnectionQuality, Room, RoomEvent } from 'livekit-client';
import {
  openRoom,
  playback,
  publisher,
  type LiveMediaAccess,
  type LiveMediaLoss,
  type LiveSource,
  type LiveView,
  type Profile,
} from './live-media';
import { callCaps } from './relay-media';

/** Where a call's media is, and the token that opens it once. */
export type CallMediaAccess = LiveMediaAccess;

/**
 * `live`: the other person is in the room. `waiting`: connected, and they are not there (not yet,
 * or they lost their connection: the seat is kept for 20 seconds). `reconnecting`: this page's
 * connection dropped and the room is healing it by itself.
 */
export type CallMediaState = 'live' | 'waiting' | 'reconnecting';

export type CallMediaEvents = {
  onState: (state: CallMediaState) => void;
  onLost: (why: LiveMediaLoss) => void;
  /** The other person is here (`here`) and sends a picture that is not muted (`picture`). */
  onRemote: (remote: { here: boolean; picture: boolean }) => void;
  /** The browser refused to play with sound: it plays muted until a tap says otherwise. */
  onSoundBlocked: () => void;
  /** This page's own side of the connection is poor or lost (`true`), or good again (`false`). */
  onQuality?: (poor: boolean) => void;
};

/** The one other person has the only place of the picture. */
const SEAT = 0;

/** The layers of a call: the top one at the caps below, and one small one for a weak network. */
export function callProfile(coarse?: boolean): Profile {
  const caps = callCaps(coarse);
  return {
    // A camera that opened larger than 640x480 is sent down to it.
    topHeight: 640,
    encoding: { maxBitrate: caps.maxBitrate, maxFramerate: caps.maxFramerate },
    layers: [{ width: 320, height: 240, maxBitrate: 150_000, maxFramerate: 15 }],
    // A voice: mono Opus with DTX, and no redundancy (a call is live, not recorded).
    audio: { preset: AudioPresets.speech, dtx: true, red: false },
  };
}

export type CallMedia = {
  /** The elements changed: draw what is there now. */
  sync: () => void;
  /** Plays the other person's sound: called inside the tap that asks for it. */
  unmute: () => void;
  /** Puts another camera in the call. The old track is the caller's to stop. */
  replaceVideo: (track: MediaStreamTrack) => Promise<void>;
  /** Puts another microphone in the call. The old track is the caller's to stop. */
  replaceAudio: (track: MediaStreamTrack) => Promise<void>;
  /** Turns off, or on again, what `isOff` says now. */
  applyOff: () => Promise<void>;
  /** Leaves the room. The page's own tracks are the page's: they are not stopped here. */
  close: () => void;
};

/**
 * Joins a call's room: the other person's picture and sound in `view`, the page's own camera and
 * microphone out. Closing it never stops the tracks. A first connection that fails, and a room that
 * ends, are `onLost` (the caller asks for a new token and tries again, or gives up).
 */
export function joinCall(
  access: CallMediaAccess,
  view: Pick<LiveView, 'video'>,
  source: LiveSource,
  events: CallMediaEvents,
  onError: (error: unknown) => void,
): CallMedia {
  const room = new Room({ adaptiveStream: true, dynacast: true, stopLocalTrackOnUnpublish: false });
  // The same loss reports for both kinds of room; this one has no guests and no host to wait for.
  const session = openRoom(
    room,
    access,
    { onState: events.onState, onLost: events.onLost },
    onError,
  );
  let here = false;
  /** Whether the first connection is made: before it, nobody is "waiting". */
  let connected = false;
  const settle = () => {
    if (session.over || !connected) return;
    events.onState(here ? 'live' : 'waiting');
  };
  const sound = playback(
    room,
    view,
    {
      onState: events.onState,
      onLost: events.onLost,
      onPeople: (people) => {
        const other = people.find((person) => person.slot === SEAT);
        here = Boolean(other);
        events.onRemote({ here, picture: other?.picture ?? false });
        settle();
      },
      onSoundBlocked: events.onSoundBlocked,
    },
    () => SEAT,
    true,
  );
  const cast = publisher(room, session, source, callProfile(), onError, settle);

  room.on(RoomEvent.Reconnecting, () => {
    if (!session.over) events.onState('reconnecting');
  });
  room.on(RoomEvent.Reconnected, settle);
  // Only this page's own side counts: the other person's quality is theirs to see.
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
      const element = view.video(SEAT);
      if (element) {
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
