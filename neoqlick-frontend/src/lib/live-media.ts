/**
 * The media of a Swipe Live: a LiveKit room. The host sends one camera and one microphone to the
 * SFU whatever the number of viewers, and each viewer receives the layer that fits their screen and
 * network. The chat (comments, reactions, removals, the end) is the Live's own socket, not this room.
 */
import {
  AudioPresets,
  DisconnectReason,
  LocalAudioTrack,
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
  let finish = () => {};
  /** Settles when the room is over: a connection that closed may never answer what was asked of it. */
  const ended = new Promise<void>((resolve) => (finish = resolve));
  const lose = (why: LiveMediaLoss) => {
    if (state.over) return;
    state.over = true;
    finish();
    events.onLost(why);
  };
  room.on(RoomEvent.Disconnected, (reason) => lose(lossOf(reason)));
  // `false`: LiveKit stops the local tracks by default, and the camera must outlive a lost room.
  const leave = () => void room.disconnect(false);
  return {
    ended,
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
        this.drop();
      }
    },
    /** Gives the room up from here, as a loss. */
    drop() {
      lose('dropped');
      leave();
    },
    close() {
      state.over = true;
      finish();
      leave();
    },
  };
}

export type LiveWatch = { close: () => void };

/** The identity of a Live's host begins so (the API gives it); nobody else's does. */
const HOST_PREFIX = 'h_';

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
  /** The host alone: whoever else publishes in the room is neither drawn nor heard here. */
  const hosts = () =>
    [...room.remoteParticipants]
      .filter(([identity]) => identity.startsWith(HOST_PREFIX))
      .map(([, participant]) => participant);

  /** The video is drawn from a track LiveKit follows; the sound joins it in the same element. */
  function play() {
    const element = video();
    if (!element || !picture) return;
    const muted = element.muted;
    picture.attach(element);
    const stream = element.srcObject;
    if (stream instanceof MediaStream) {
      for (const participant of hosts()) {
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
    hosts().some((participant) => participant.getTrackPublication(Track.Source.Camera));

  function settle() {
    if (session.over) return;
    if (picture) events.onState('live');
    else if (!coming()) events.onState('waiting');
  }

  room.on(RoomEvent.TrackSubscribed, (track, _publication, participant) => {
    if (!participant.identity.startsWith(HOST_PREFIX)) return;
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

/** The page's camera and microphone, and which of them the host has turned off. */
export type LiveSource = {
  tracks: () => MediaStreamTrack[];
  isOff: (kind: 'video' | 'audio') => boolean;
};

export type LiveBroadcast = {
  /** Puts another camera in the broadcast. The old track is the caller's to stop. */
  replaceVideo: (track: MediaStreamTrack) => Promise<void>;
  /** Turns off, or on again, what `isOff` says now. */
  applyOff: () => Promise<void>;
  close: () => void;
};

/**
 * Sends the host's camera and microphone. The tracks are the page's: closing never stops them.
 *
 * What the host turned off is muted in LiveKit, never only with `track.enabled`: the library writes
 * `enabled` by itself from its own mute each time it takes a track (a flip, a new room), so a camera
 * that only the page had turned off would go back on air.
 */
export function broadcastLive(
  access: LiveMediaAccess,
  source: LiveSource,
  events: LiveMediaEvents,
  onError: (error: unknown) => void,
): LiveBroadcast {
  const room = new Room({ dynacast: true, stopLocalTrackOnUnpublish: false });
  const session = openRoom(room, access, events, onError);
  let camera: LocalVideoTrack | null = null;
  let microphone: LocalAudioTrack | null = null;
  /** The first publication is done, and LiveKit is not healing the room: the tracks are its own. */
  let ready = false;
  let healing = false;
  /** The camera of a flip that LiveKit has not taken yet. */
  let next: MediaStreamTrack | null = null;

  const match = (track: LocalVideoTrack | LocalAudioTrack | null, off: boolean) =>
    off ? track?.mute() : track?.unmute();
  const mute = () =>
    Promise.all([match(camera, source.isOff('video')), match(microphone, source.isOff('audio'))]);

  /**
   * Gives LiveKit what the page wants now, once it holds the tracks. A mute or a flip made while they
   * are being published (the first time, or again after a restart) would be lost: the server is only
   * told about tracks it knows. Until then the page's own `enabled` keeps what is off, off.
   */
  async function settle() {
    if (session.over) return;
    // Before the flip too: LiveKit turns a new camera on or off by the mute it has at that moment.
    await mute();
    if (next && camera) {
      const track = next;
      await camera.replaceTrack(track, true);
      if (next === track) next = null;
      // LiveKit wrote it from its own mute, which is behind when a restart began meanwhile.
      track.enabled = !source.isOff('video');
      // The next `Reconnected` settles again.
      if (healing) return;
      await mute();
    }
    if (session.over || healing) return;
    // LiveKit says it is back also when a track could not be published again.
    const { localParticipant } = room;
    if (
      (camera && !localParticipant.getTrackPublication(Track.Source.Camera)) ||
      (microphone && !localParticipant.getTrackPublication(Track.Source.Microphone))
    ) {
      session.drop();
      return;
    }
    events.onState('live');
  }

  async function publish() {
    for (const track of source.tracks()) {
      if (track.kind === 'video') camera = new LocalVideoTrack(track, undefined, true);
      else microphone = new LocalAudioTrack(track, undefined, true);
    }
    // Before anything is sent: what is off never goes out, not even for an instant.
    await mute();
    if (camera && !session.over) {
      await room.localParticipant.publishTrack(camera, {
        source: Track.Source.Camera,
        videoCodec: liveVideoCodec(),
        videoEncoding: LIVE_ENCODING,
        simulcast: true,
        videoSimulcastLayers: LIVE_LAYERS.map(
          (layer) =>
            new VideoPreset(layer.width, layer.height, layer.maxBitrate, layer.maxFramerate),
        ),
      });
    }
    if (microphone && !session.over) {
      await room.localParticipant.publishTrack(microphone, {
        source: Track.Source.Microphone,
        audioPreset: AudioPresets.music,
        dtx: true,
        red: true,
      });
    }
    ready = true;
    if (!healing) await settle();
  }

  room.on(RoomEvent.Reconnecting, () => {
    healing = true;
    if (!session.over) events.onState('reconnecting');
  });
  room.on(RoomEvent.Reconnected, () => {
    healing = false;
    if (!ready) return;
    settle().catch((error: unknown) => {
      if (session.over || healing) return;
      onError(error);
      session.drop();
    });
  });
  void session.connect(publish);

  return {
    async replaceVideo(track) {
      next = track;
      if (!ready || healing) return;
      await Promise.race([camera?.replaceTrack(track, true), session.ended]);
      if (session.over) return;
      if (next === track) next = null;
      // LiveKit mutes a camera that the system took away: the new one starts as the host has it.
      if (!healing) await mute();
    },
    async applyOff() {
      if (ready && !healing) await mute();
    },
    close: () => session.close(),
  };
}
