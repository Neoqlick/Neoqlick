/**
 * The media of a Swipe Live: a LiveKit room. The host sends one camera and one microphone to the
 * SFU whatever the number of viewers, and each viewer receives the layer that fits their screen and
 * network. The chat (comments, reactions, removals, the end) is the Live's own socket, not this room.
 */
import {
  AudioPresets,
  DisconnectReason,
  LocalVideoTrack,
  Room,
  RoomEvent,
  Track,
  VideoPreset,
  type RemoteTrack,
  type RoomConnectOptions,
} from 'livekit-client';

/** Where a Live's media is, and the token that opens it once (it lasts two minutes). */
export type LiveMediaAccess = { url: string; token: string };

/**
 * `live`: the media flows. `waiting`: in the room, and the host is not. `reconnecting`: the
 * connection dropped and the room is healing it by itself.
 */
export type LiveMediaState = 'live' | 'waiting' | 'reconnecting';

/**
 * Why the room is over for this page. `replaced`: the same person opened it somewhere else.
 * `removed`: the server took the person out. `dropped`: anything else (a lost network, a restart):
 * worth another try with a new ticket.
 */
export type LiveMediaLoss = 'replaced' | 'removed' | 'dropped';

export type LiveMediaEvents = {
  onState: (state: LiveMediaState) => void;
  onLost: (why: LiveMediaLoss) => void;
};

/** Portrait, as the page shows it: 720p at 24 fps, and the two smaller layers of the simulcast. */
export const LIVE_ENCODING = { maxBitrate: 1_200_000, maxFramerate: 24 } as const;
export const LIVE_LAYERS = [
  { width: 180, height: 320, maxBitrate: 150_000, maxFramerate: 15 },
  { width: 360, height: 640, maxBitrate: 450_000, maxFramerate: 20 },
] as const;

const CONNECT: RoomConnectOptions = { autoSubscribe: true };

export function lossOf(reason: DisconnectReason | undefined): LiveMediaLoss {
  if (reason === DisconnectReason.DUPLICATE_IDENTITY) return 'replaced';
  if (reason === DisconnectReason.PARTICIPANT_REMOVED) return 'removed';
  return 'dropped';
}

/** H.264 where the browser can send it (a recording copies it as it is), VP8 anywhere else. */
export function liveVideoCodec(): 'h264' | 'vp8' {
  const codecs =
    typeof RTCRtpSender !== 'undefined' && typeof RTCRtpSender.getCapabilities === 'function'
      ? (RTCRtpSender.getCapabilities('video')?.codecs ?? [])
      : [];
  return codecs.some((codec) => codec.mimeType.toLowerCase() === 'video/h264') ? 'h264' : 'vp8';
}

/**
 * Opens a room and reports its end once. Closing it from here is not a loss. The first connection
 * failing is one: the caller decides whether to try again.
 */
function openRoom(
  room: Room,
  access: LiveMediaAccess,
  events: LiveMediaEvents,
  onError: (error: unknown) => void,
) {
  const state = { over: false };
  const lose = (why: LiveMediaLoss) => {
    if (state.over) return;
    state.over = true;
    events.onLost(why);
  };
  room.on(RoomEvent.Disconnected, (reason) => lose(lossOf(reason)));
  // `false`: LiveKit stops the local tracks by default, and the camera must outlive a lost room.
  const leave = () => void room.disconnect(false);
  return {
    get over() {
      return state.over;
    },
    /** Connects, then runs `then` (publishing) as part of the same attempt. */
    async connect(then?: () => Promise<void>) {
      try {
        await room.connect(access.url, access.token, CONNECT);
        if (!state.over) await then?.();
      } catch (error) {
        if (state.over) return;
        onError(error);
        lose('dropped');
        leave();
      }
    },
    close() {
      state.over = true;
      leave();
    },
  };
}

export type LiveWatch = { close: () => void };

/** Plays a Live in `video`: the host's picture and sound, with the page's own mute kept. */
export function watchLive(
  access: LiveMediaAccess,
  video: () => HTMLVideoElement | null,
  events: LiveMediaEvents,
  onError: (error: unknown) => void,
): LiveWatch {
  // The page picks nothing: LiveKit asks for the layer that the element's size and the network take.
  const room = new Room({ adaptiveStream: true });
  const session = openRoom(room, access, events, onError);
  let picture: RemoteTrack | null = null;

  /** The video is drawn from a track LiveKit follows; the sound joins it in the same element. */
  function play() {
    const element = video();
    if (!element || !picture) return;
    const muted = element.muted;
    picture.attach(element);
    const stream = element.srcObject;
    if (stream instanceof MediaStream) {
      for (const participant of room.remoteParticipants.values()) {
        const sound = participant.getTrackPublication(Track.Source.Microphone)?.track;
        if (sound && !stream.getTracks().includes(sound.mediaStreamTrack)) {
          for (const old of stream.getAudioTracks()) stream.removeTrack(old);
          stream.addTrack(sound.mediaStreamTrack);
        }
      }
    }
    // Attaching sets it by itself; whether the Live is heard is the viewer's choice.
    element.muted = muted;
    void element.play()?.catch(() => undefined);
  }

  /** The host is sending a picture that has not arrived yet: neither live nor waiting for them. */
  const coming = () =>
    [...room.remoteParticipants.values()].some((participant) =>
      participant.getTrackPublication(Track.Source.Camera),
    );

  function settle() {
    if (session.over) return;
    if (picture) events.onState('live');
    else if (!coming()) events.onState('waiting');
  }

  room.on(RoomEvent.TrackSubscribed, (track) => {
    if (track.kind === Track.Kind.Video) picture = track;
    play();
    settle();
  });
  room.on(RoomEvent.TrackUnsubscribed, (track) => {
    if (track !== picture) return;
    track.detach();
    picture = null;
    settle();
  });
  room.on(RoomEvent.Reconnecting, () => {
    if (!session.over) events.onState('reconnecting');
  });
  room.on(RoomEvent.Reconnected, settle);
  void session.connect(async () => settle());

  return {
    close() {
      picture?.detach();
      picture = null;
      session.close();
    },
  };
}

export type LiveBroadcast = {
  /** Puts another camera in the broadcast. The old track is the caller's to stop. */
  replaceVideo: (track: MediaStreamTrack) => Promise<void>;
  close: () => void;
};

/** Sends the host's camera and microphone. The tracks are the page's: closing never stops them. */
export function broadcastLive(
  access: LiveMediaAccess,
  tracks: () => MediaStreamTrack[],
  events: LiveMediaEvents,
  onError: (error: unknown) => void,
): LiveBroadcast {
  const room = new Room({ dynacast: true, stopLocalTrackOnUnpublish: false });
  const session = openRoom(room, access, events, onError);
  /** The camera of a flip made while the room was still publishing the first one. */
  let camera: MediaStreamTrack | null = null;

  const sent = () => {
    const track = room.localParticipant.getTrackPublication(Track.Source.Camera)?.track;
    return track instanceof LocalVideoTrack ? track : null;
  };

  async function publish() {
    for (const track of tracks()) {
      if (session.over) return;
      if (track.kind === 'video') {
        const codec = liveVideoCodec();
        await room.localParticipant.publishTrack(track, {
          source: Track.Source.Camera,
          videoCodec: codec,
          videoEncoding: LIVE_ENCODING,
          simulcast: true,
          videoSimulcastLayers: LIVE_LAYERS.map(
            (layer) =>
              new VideoPreset(layer.width, layer.height, layer.maxBitrate, layer.maxFramerate),
          ),
        });
      } else {
        await room.localParticipant.publishTrack(track, {
          source: Track.Source.Microphone,
          audioPreset: AudioPresets.music,
          dtx: true,
          red: true,
        });
      }
    }
    if (camera && !session.over) await sent()?.replaceTrack(camera, true);
    if (!session.over) events.onState('live');
  }

  room.on(RoomEvent.Reconnecting, () => {
    if (!session.over) events.onState('reconnecting');
  });
  room.on(RoomEvent.Reconnected, () => {
    if (!session.over) events.onState('live');
  });
  void session.connect(publish);

  return {
    async replaceVideo(track) {
      camera = track;
      await sent()?.replaceTrack(track, true);
    },
    close: () => session.close(),
  };
}
