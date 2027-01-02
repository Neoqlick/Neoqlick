/**
 * The media of a Swipe Live: a LiveKit room. The host sends one camera and one microphone to the
 * SFU whatever the number of viewers, and each viewer receives the layer that fits their screen and
 * network. A viewer who goes on camera next to the host publishes in the same room, with the
 * identity they already have, and leaves it as a viewer again. The chat (comments, reactions,
 * removals, the end) is the Live's own socket, not this room.
 */
import {
  AudioPresets,
  ConnectionQuality,
  DisconnectReason,
  LocalAudioTrack,
  LocalVideoTrack,
  Room,
  RoomEvent,
  Track,
  VideoPreset,
  type AudioPreset,
  type RemoteTrack,
  type RoomConnectOptions,
} from 'livekit-client';
import { LIVE_GUESTS_MAX, LIVE_PERMISSION_WAIT_MS } from './live-stage';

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

/** Somebody who has a place in the picture: the host (slot 0) or a guest (1 to 3). */
export type LiveMediaPerson = {
  slot: number;
  /** A picture is arriving and the camera is not off: otherwise the tile is dark. */
  picture: boolean;
};

export type LiveMediaEvents = {
  onState: (state: LiveMediaState) => void;
  onLost: (why: LiveMediaLoss) => void;
  /** Who is in the room with a place on screen, when that changes. */
  onPeople?: (people: LiveMediaPerson[]) => void;
  /** This page's own place on camera (the slot the server gave it), or null. */
  onSelf?: (slot: number | null) => void;
  /** The browser refused to play with sound: the picture plays muted, and the page says so. */
  onSoundBlocked?: () => void;
  /** The host's own side of the connection is poor or lost (`true`), or good again (`false`). */
  onQuality?: (poor: boolean) => void;
  /** LiveKit found complete silence on the microphone it published. */
  onSilence?: () => void;
};

/** Portrait, as the page shows it: 720p at 24 fps, and the two smaller layers of the simulcast. */
export const LIVE_ENCODING = { maxBitrate: 1_200_000, maxFramerate: 24 } as const;
export const LIVE_LAYERS = [
  { width: 180, height: 320, maxBitrate: 150_000, maxFramerate: 15 },
  { width: 360, height: 640, maxBitrate: 450_000, maxFramerate: 20 },
] as const;
/** A guest sends less than the host: one picture of its own among up to four on a phone. */
export const LIVE_GUEST_ENCODING = { maxBitrate: 700_000, maxFramerate: 24 } as const;
/** The top layer of a guest is 540x960: the camera is open at 720x1280 and is not opened again. */
export const LIVE_GUEST_TOP_HEIGHT = 960;
export const LIVE_GUEST_LAYERS = [
  { width: 270, height: 480, maxBitrate: 250_000, maxFramerate: 15 },
] as const;

export type Profile = {
  /** The top layer is sent no taller than this: the sender scales the camera down. */
  topHeight?: number;
  encoding: { maxBitrate: number; maxFramerate: number };
  layers: readonly { width: number; height: number; maxBitrate: number; maxFramerate: number }[];
  /** How the microphone is sent: a Live's is music-grade with redundancy; a call's is a voice. */
  audio?: { preset: AudioPreset; dtx: boolean; red: boolean };
};
const LIVE_AUDIO = { preset: AudioPresets.music, dtx: true, red: true } as const;
const HOST_PROFILE: Profile = { encoding: LIVE_ENCODING, layers: LIVE_LAYERS };
const GUEST_PROFILE: Profile = {
  topHeight: LIVE_GUEST_TOP_HEIGHT,
  encoding: LIVE_GUEST_ENCODING,
  layers: LIVE_GUEST_LAYERS,
};

/**
 * The options of a publication cannot make the top layer smaller than the camera (it is the
 * camera's own size), so the sender is told: the top encoding is sent at `height` and the camera
 * stays as it was opened. A browser that refuses leaves the layer as it was, which still works.
 */
export async function capTopLayer(track: LocalVideoTrack, height: number): Promise<void> {
  try {
    const settings = track.mediaStreamTrack.getSettings?.() ?? {};
    const tall = Math.max(settings.width ?? 0, settings.height ?? 0);
    if (tall <= height || !track.sender) return;
    const parameters = track.sender.getParameters();
    const encodings = parameters.encodings ?? [];
    // The top layer by its name, or by being the largest: a browser may not name or order them.
    const top =
      encodings.find((encoding) => encoding.rid === 'f') ??
      encodings.toSorted(
        (a, b) => (a.scaleResolutionDownBy ?? 1) - (b.scaleResolutionDownBy ?? 1),
      )[0];
    if (!top) return;
    top.scaleResolutionDownBy = tall / height;
    await track.sender.setParameters(parameters);
  } catch {
    // The camera goes out at its own size.
  }
}

/** The browser will not play with sound until the person has touched the page. */
export function soundRefused(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'NotAllowedError'
  );
}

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
export function openRoom(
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
export type Session = ReturnType<typeof openRoom>;

/** The identity of a Live's host begins so (the API gives it); nobody else's does. */
const HOST_PREFIX = 'h_';

/**
 * The place of somebody in the picture: 0 for the host, the slot the API wrote in a guest's metadata
 * (1 to 3) for a guest, and none for anybody else (a viewer is hidden, and one who is not a guest
 * has no slot, so is neither drawn nor heard).
 */
export function slotOf(identity: string, metadata: string | undefined): number | null {
  if (identity.startsWith(HOST_PREFIX)) return 0;
  const slot = Number(metadata);
  return Number.isInteger(slot) && slot >= 1 && slot <= LIVE_GUESTS_MAX ? slot : null;
}

/** What a page draws the room in: the element of each place, and what it puts on camera. */
export type LiveView = {
  /** The element a place is drawn in (0 is the host); null while it is not on screen. */
  video: (slot: number) => HTMLVideoElement | null;
};

/**
 * Draws and plays the host and the guests of a room, each in the element of their place: the
 * picture a track brings and the sound of the same person, with the mute the page has chosen.
 * Anybody without a place is neither drawn nor heard.
 */
export function playback(
  room: Room,
  view: LiveView,
  events: LiveMediaEvents,
  /** Who has a place: a Live has a host and guests; a call has its one other person. */
  seatOf: (identity: string, metadata: string | undefined) => number | null = slotOf,
  /**
   * Whether a person with a voice and no picture is heard (a call with the camera denied). A Live
   * plays nobody's sound without their picture, as it always has.
   */
  voices = false,
) {
  /** The cameras that arrived, by identity: the place of a person can come after their picture. */
  const pictures = new Map<string, RemoteTrack>();
  const drawn = new Map<number, RemoteTrack>();
  let told = '';

  const people = () =>
    [...room.remoteParticipants].flatMap(([identity, participant]) => {
      const slot = seatOf(identity, participant.metadata);
      return slot === null ? [] : [{ identity, participant, slot }];
    });

  function tell(now: ReturnType<typeof people>) {
    const list = now
      .map(({ identity, participant, slot }) => ({
        slot,
        picture:
          pictures.has(identity) && !participant.getTrackPublication(Track.Source.Camera)?.isMuted,
      }))
      .toSorted((a, b) => a.slot - b.slot);
    const key = JSON.stringify(list);
    if (key === told) return;
    told = key;
    events.onPeople?.(list);
  }

  /** A browser may refuse sound it was not asked for: then it plays muted, and the page is told. */
  async function start(element: HTMLVideoElement) {
    try {
      await element.play();
    } catch (error) {
      // Only a refusal is one: a play that was interrupted (a new source, as Safari, iOS and Firefox
      // give it on every attach) leaves the sound as the person has it.
      if (!soundRefused(error) || element.muted) return;
      element.muted = true;
      events.onSoundBlocked?.();
      await element.play?.()?.catch(() => undefined);
    }
  }

  /** Who sits in each place whose element holds a stream. */
  const seated = new Map<number, string>();

  /** The video is drawn from a track LiveKit follows; the sound joins it in the same element. */
  function play() {
    const now = people();
    // What lost its place, or its picture, is let go of.
    for (const [slot, track] of drawn) {
      const person = now.find((one) => one.slot === slot);
      if (!person || pictures.get(person.identity) !== track) {
        track.detach();
        drawn.delete(slot);
      }
    }
    // The sound goes with the place, not with the picture: a camera that drops leaves the voice.
    for (const [slot, identity] of seated) {
      if (now.some((one) => one.slot === slot && one.identity === identity)) continue;
      seated.delete(slot);
      const element = view.video(slot);
      const stream = element?.srcObject;
      // The source first: Chromium can go on playing a stream that loses its tracks while attached.
      if (element) element.srcObject = null;
      if (stream instanceof MediaStream) {
        for (const old of stream.getAudioTracks()) stream.removeTrack(old);
      }
    }
    for (const { identity, participant, slot } of now) {
      const picture = pictures.get(identity);
      const element = view.video(slot);
      if (!element || (!picture && !voices)) continue;
      const muted = element.muted;
      if (picture) {
        picture.attach(element);
        drawn.set(slot, picture);
      } else if (!(element.srcObject instanceof MediaStream)) {
        element.srcObject = new MediaStream();
      }
      seated.set(slot, identity);
      const stream = element.srcObject;
      if (stream instanceof MediaStream) {
        const sound = participant.getTrackPublication(Track.Source.Microphone)?.track;
        if (sound && !stream.getTracks().includes(sound.mediaStreamTrack)) {
          for (const old of stream.getAudioTracks()) stream.removeTrack(old);
          stream.addTrack(sound.mediaStreamTrack);
        }
      }
      // Attaching sets it by itself; whether the Live is heard is the viewer's choice.
      element.muted = muted;
      void start(element);
    }
    tell(now);
  }

  room.on(RoomEvent.TrackSubscribed, (track, _publication, participant) => {
    if (track.kind === Track.Kind.Video) pictures.set(participant.identity, track);
    play();
  });
  room.on(RoomEvent.TrackUnsubscribed, (track) => {
    for (const [identity, held] of pictures) if (held === track) pictures.delete(identity);
    play();
  });
  room.on(RoomEvent.ParticipantMetadataChanged, () => play());
  room.on(RoomEvent.ParticipantConnected, () => play());
  room.on(RoomEvent.ParticipantDisconnected, (participant) => {
    pictures.delete(participant.identity);
    play();
  });
  room.on(RoomEvent.TrackMuted, () => play());
  room.on(RoomEvent.TrackUnmuted, () => play());

  return {
    play,
    /** The host's picture is here. */
    hostPicture: () => people().some(({ identity, slot }) => slot === 0 && pictures.has(identity)),
    /** The host is sending a picture that has not arrived yet. */
    hostComing: () =>
      people().some(
        ({ participant, slot }) =>
          slot === 0 && participant.getTrackPublication(Track.Source.Camera),
      ),
    close() {
      for (const track of drawn.values()) track.detach();
      drawn.clear();
      // A late event of this room must not empty an element that another room draws in by then.
      seated.clear();
      pictures.clear();
    },
  };
}

/** The page's camera and microphone, and which of them the person has turned off. */
export type LiveSource = {
  tracks: () => MediaStreamTrack[];
  isOff: (kind: 'video' | 'audio') => boolean;
};

export type LiveBroadcast = {
  /** Puts another camera in the broadcast. The old track is the caller's to stop. */
  replaceVideo: (track: MediaStreamTrack) => Promise<void>;
  /** Turns off, or on again, what `isOff` says now. */
  applyOff: () => Promise<void>;
  /** The elements of the places changed: draw what is there now. */
  sync: () => void;
  /**
   * Asks the published microphone whether it hears nothing: `true` for silence, `false` for sound,
   * and `null` when there is no microphone to ask (or the room is over).
   */
  checkSilence?: () => Promise<boolean | null>;
  close: () => void;
};

/**
 * What a page sends: its own camera and microphone, in the room it is in. The tracks are the
 * page's: neither closing nor stopping this ever stops them.
 *
 * What the person turned off is muted in LiveKit, never only with `track.enabled`: the library
 * writes `enabled` by itself from its own mute each time it takes a track (a flip, a new room), so a
 * camera that only the page had turned off would go back on air.
 */
export function publisher(
  room: Room,
  session: Session,
  source: LiveSource,
  profile: Profile,
  onError: (error: unknown) => void,
  /** Everything is published and the room is not healing. */
  announce: () => void,
) {
  let camera: LocalVideoTrack | null = null;
  let microphone: LocalAudioTrack | null = null;
  /** The first publication is done, and LiveKit is not healing the room: the tracks are its own. */
  let ready = false;
  let healing = false;
  let stopped = false;
  /** The camera of a flip that LiveKit has not taken yet. */
  let next: MediaStreamTrack | null = null;
  /** The microphone of a change that LiveKit has not taken yet (the room was healing). */
  let nextMicrophone: MediaStreamTrack | null = null;
  /** The one publication in flight for each kind: a second arrival waits for it, never doubles it. */
  let addingCamera: Promise<void> | null = null;
  let addingMicrophone: Promise<void> | null = null;

  const match = (track: LocalVideoTrack | LocalAudioTrack | null, off: boolean) =>
    off ? track?.mute() : track?.unmute();
  /**
   * A kind whose track is being published is left alone: LiveKit drops a mute of a track with no sid,
   * and would then believe it done. The publication ends by matching the person's choice itself.
   */
  const mute = () =>
    Promise.all([
      match(addingCamera ? null : camera, source.isOff('video')),
      match(addingMicrophone ? null : microphone, source.isOff('audio')),
    ]);

  /**
   * Gives LiveKit what the page wants now, once it holds the tracks. A mute or a flip made while they
   * are being published (the first time, or again after a restart) would be lost: the server is only
   * told about tracks it knows. Until then the page's own `enabled` keeps what is off, off.
   */
  async function settle() {
    if (session.over || stopped) return;
    // A camera or a microphone that was not there when the room opened and is now: published once.
    if (!camera && next) await addCamera(next);
    if (!microphone && nextMicrophone) await addMicrophone(nextMicrophone);
    if (session.over || stopped) return;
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
    if (nextMicrophone && microphone) {
      const track = nextMicrophone;
      await microphone.replaceTrack(track, true);
      if (nextMicrophone === track) nextMicrophone = null;
      track.enabled = !source.isOff('audio');
      if (healing) return;
      await mute();
    }
    if (session.over || healing || stopped) return;
    // LiveKit says it is back also when a track could not be published again.
    const { localParticipant } = room;
    if (
      (camera && !localParticipant.getTrackPublication(Track.Source.Camera)) ||
      (microphone && !localParticipant.getTrackPublication(Track.Source.Microphone))
    ) {
      session.drop();
      return;
    }
    announce();
  }

  /** What the person wants is matched until it stays the same: a press during the publication counts. */
  async function matchSettled(track: LocalVideoTrack | LocalAudioTrack, kind: 'video' | 'audio') {
    for (let want = source.isOff(kind); ; want = source.isOff(kind)) {
      await match(track, want);
      if (source.isOff(kind) === want) return;
    }
  }

  /** A publication that fails when the room is already going is tried once more, then the room is lost. */
  async function late(send: () => Promise<void>) {
    try {
      await send();
    } catch {
      if (session.over || stopped) return;
      try {
        await send();
      } catch (error) {
        if (session.over || stopped) return;
        onError(error);
        session.drop();
      }
    }
  }

  /** Takes the camera's first track on air (off stays off: muted before it is sent). */
  function addCamera(track: MediaStreamTrack): Promise<void> {
    if (addingCamera) return addingCamera;
    const send = async () => {
      const local = new LocalVideoTrack(track, undefined, true);
      camera = local;
      try {
        await match(local, source.isOff('video'));
        await room.localParticipant.publishTrack(local, {
          source: Track.Source.Camera,
          videoCodec: liveVideoCodec(),
          videoEncoding: profile.encoding,
          simulcast: true,
          videoSimulcastLayers: profile.layers.map(
            (layer) =>
              new VideoPreset(layer.width, layer.height, layer.maxBitrate, layer.maxFramerate),
          ),
        });
      } catch (error) {
        // Not on air: the next try (or a new room) starts from nothing.
        if (camera === local) camera = null;
        await room.localParticipant.unpublishTrack(local, false).catch(() => undefined);
        throw error;
      }
      if (next === track) next = null;
      if (stopped || session.over) {
        await room.localParticipant.unpublishTrack(local, false).catch(() => undefined);
        return;
      }
      // What was pressed while it was being published is done now, when the server knows the track.
      await matchSettled(local, 'video');
      if (profile.topHeight) await capTopLayer(local, profile.topHeight);
    };
    const adding = (async () => {
      if (camera || session.over || stopped) return;
      if (ready) await late(send);
      else await send();
    })();
    addingCamera = adding;
    const clear = () => {
      if (addingCamera === adding) addingCamera = null;
    };
    adding.then(clear, clear);
    return adding;
  }

  function addMicrophone(track: MediaStreamTrack): Promise<void> {
    if (addingMicrophone) return addingMicrophone;
    const send = async () => {
      const local = new LocalAudioTrack(track, undefined, true);
      microphone = local;
      try {
        await match(local, source.isOff('audio'));
        await room.localParticipant.publishTrack(local, {
          source: Track.Source.Microphone,
          audioPreset: (profile.audio ?? LIVE_AUDIO).preset,
          dtx: (profile.audio ?? LIVE_AUDIO).dtx,
          red: (profile.audio ?? LIVE_AUDIO).red,
        });
      } catch (error) {
        if (microphone === local) microphone = null;
        await room.localParticipant.unpublishTrack(local, false).catch(() => undefined);
        throw error;
      }
      if (nextMicrophone === track) nextMicrophone = null;
      if (stopped || session.over) {
        await room.localParticipant.unpublishTrack(local, false).catch(() => undefined);
        return;
      }
      await matchSettled(local, 'audio');
    };
    const adding = (async () => {
      if (microphone || session.over || stopped) return;
      if (ready) await late(send);
      else await send();
    })();
    addingMicrophone = adding;
    const clear = () => {
      if (addingMicrophone === adding) addingMicrophone = null;
    };
    adding.then(clear, clear);
    return adding;
  }

  async function publish() {
    // Before anything is sent: what is off never goes out, not even for an instant (each track is
    // muted before its publication).
    const tracks = source.tracks();
    const video = tracks.find((track) => track.kind === 'video');
    const audio = tracks.find((track) => track.kind !== 'video');
    if (video) await addCamera(video);
    if (audio) await addMicrophone(audio);
    ready = true;
    if (!healing) await settle();
  }

  const reconnecting = () => {
    healing = true;
  };
  const reconnected = () => {
    healing = false;
    if (!ready || stopped) return;
    // A restart of the connection may give the encodings back as the camera has them.
    if (camera && profile.topHeight) void capTopLayer(camera, profile.topHeight);
    settle().catch((error: unknown) => {
      if (session.over || healing || stopped) return;
      onError(error);
      session.drop();
    });
  };
  room.on(RoomEvent.Reconnecting, reconnecting);
  room.on(RoomEvent.Reconnected, reconnected);

  return {
    publish,
    async replaceVideo(track: MediaStreamTrack) {
      next = track;
      if (!ready || healing || stopped) return;
      // No camera was on air (it was gone when the room opened): this one is published now, once.
      if (!camera || addingCamera) {
        await Promise.race([
          (async () => {
            if (addingCamera) await addingCamera;
            if (next !== track) return;
            if (!camera) await addCamera(track);
            else await camera.replaceTrack(track, true);
            if (next === track) next = null;
          })(),
          session.ended,
        ]);
        if (session.over || stopped || healing) return;
        await mute();
        return;
      }
      await Promise.race([camera?.replaceTrack(track, true), session.ended]);
      if (session.over) return;
      if (next === track) next = null;
      // LiveKit mutes a camera that the system took away: the new one starts as the person has it.
      if (!healing) await mute();
    },
    async applyOff() {
      if (ready && !healing) await mute();
    },
    /** Another microphone in the same publication (a call lets the person choose one). */
    async replaceAudio(track: MediaStreamTrack) {
      if (stopped) return;
      // Kept while the room heals: the next `Reconnected` puts it in.
      nextMicrophone = track;
      if (!ready || healing) return;
      if (!microphone || addingMicrophone) {
        await Promise.race([
          (async () => {
            if (addingMicrophone) await addingMicrophone;
            if (nextMicrophone !== track) return;
            if (!microphone) await addMicrophone(track);
            else await microphone.replaceTrack(track, true);
            if (nextMicrophone === track) nextMicrophone = null;
          })(),
          session.ended,
        ]);
        if (!session.over && !healing) await mute();
        return;
      }
      await Promise.race([microphone.replaceTrack(track, true), session.ended]);
      if (!session.over && nextMicrophone === track) nextMicrophone = null;
      if (!session.over && !healing) await mute();
    },
    async checkSilence(): Promise<boolean | null> {
      const track = microphone;
      if (!track || !ready || stopped) return null;
      try {
        return await track.checkForSilence();
      } catch {
        return null;
      }
    },
    /** Takes the camera and the microphone off the air; the page stops its own tracks. */
    async stop() {
      stopped = true;
      room.off(RoomEvent.Reconnecting, reconnecting);
      room.off(RoomEvent.Reconnected, reconnected);
      const sent = [camera, microphone];
      camera = null;
      microphone = null;
      ready = false;
      next = null;
      nextMicrophone = null;
      for (const track of sent) {
        if (!track) continue;
        // Not stopped here either: the track is the page's, and the page has stopped it.
        await room.localParticipant.unpublishTrack(track, false).catch(() => undefined);
      }
    },
  };
}

export type LiveWatch = LiveBroadcast;

/** What a watching page puts on camera: nothing until it is a guest, and nothing again after. */
export type LiveWatchView = LiveView & {
  /** The camera and microphone to send, or null: a viewer sends nothing. */
  source: () => LiveSource | null;
};

/**
 * Plays a Live: the host's picture and sound and the guests', each in the element of its place,
 * with the page's own mute kept. When `view.source()` has something (the page is a guest) the same
 * room carries it too; when it has nothing again it is taken off the air. Nothing is sent until
 * `sync` finds a source, and a source is only given after "Go live".
 */
export function watchLive(
  access: LiveMediaAccess,
  view: LiveWatchView,
  events: LiveMediaEvents,
  onError: (error: unknown) => void,
): LiveWatch {
  // The page picks nothing: LiveKit asks for the layer that the element's size and the network take.
  const room = new Room({ adaptiveStream: true, dynacast: true, stopLocalTrackOnUnpublish: false });
  const session = openRoom(room, access, events, onError);
  const sound = playback(room, view, events);
  let cast: ReturnType<typeof publisher> | null = null;
  /** The source the cast sends: a new turn is a new one. */
  let sending: LiveSource | null = null;

  function settle() {
    if (session.over) return;
    if (sound.hostPicture()) events.onState('live');
    else if (!sound.hostComing()) events.onState('waiting');
  }

  /** Whoever has the permission to publish can: it arrives with the server's update, not before. */
  const waiting = new Set<() => void>();
  /** The permission never came in time: when it does come, whatever the page then wants goes out. */
  let lateGrant = false;
  room.on(RoomEvent.ParticipantPermissionsChanged, (_previous, participant) => {
    if (participant !== room.localParticipant) return;
    for (const wake of waiting) wake();
    if (lateGrant && room.localParticipant.permissions?.canPublish) {
      lateGrant = false;
      carry();
    }
  });
  const allowed = () =>
    new Promise<boolean>((resolve) => {
      if (room.localParticipant.permissions?.canPublish) {
        resolve(true);
        return;
      }
      const done = (yes: boolean) => {
        clearTimeout(timer);
        waiting.delete(wake);
        resolve(yes);
      };
      const wake = () => {
        if (room.localParticipant.permissions?.canPublish) done(true);
      };
      const timer = setTimeout(() => done(false), LIVE_PERMISSION_WAIT_MS);
      waiting.add(wake);
    });

  const tellSelf = () => {
    const slot = Number(room.localParticipant.metadata);
    events.onSelf?.(Number.isInteger(slot) && slot >= 1 && slot <= LIVE_GUESTS_MAX ? slot : null);
  };
  room.on(RoomEvent.ParticipantMetadataChanged, (_metadata, participant) => {
    if (participant === room.localParticipant) tellSelf();
  });

  /** Sends what the page has to send, or takes it off the air when it has nothing. */
  function carry() {
    const wanted = session.over ? null : view.source();
    if (!wanted) {
      const old = cast;
      cast = null;
      sending = null;
      void old?.stop();
      return;
    }
    if (cast && sending === wanted) return;
    const old = cast;
    void old?.stop();
    sending = wanted;
    const turn = publisher(room, session, wanted, GUEST_PROFILE, onError, () => undefined);
    cast = turn;
    void (async () => {
      try {
        if (!(await allowed())) {
          // Not live, and not believing so: nothing is held for it, and a later grant sends.
          if (cast === turn) {
            cast = null;
            sending = null;
            lateGrant = true;
            void turn.stop();
          }
          return;
        }
        // The turn may have ended while the permission was awaited.
        if (cast !== turn || session.over) return;
        await turn.publish();
      } catch (error) {
        if (cast !== turn || session.over) return;
        onError(error);
        session.drop();
      }
    })();
  }

  room.on(RoomEvent.Reconnecting, () => {
    if (!session.over) events.onState('reconnecting');
  });
  room.on(RoomEvent.Reconnected, settle);
  room.on(RoomEvent.TrackSubscribed, settle);
  room.on(RoomEvent.TrackUnsubscribed, settle);
  void session.connect(async () => {
    tellSelf();
    sound.play();
    settle();
    carry();
  });

  return {
    sync() {
      if (session.over) return;
      sound.play();
      carry();
    },
    replaceVideo: async (track) => void (await cast?.replaceVideo(track)),
    applyOff: async () => void (await cast?.applyOff()),
    close() {
      const old = cast;
      cast = null;
      sending = null;
      sound.close();
      session.close();
      void old?.stop();
    },
  };
}

/**
 * Sends the host's camera and microphone, and draws and plays the guests that come. The tracks are
 * the page's: closing never stops them.
 */
export function broadcastLive(
  access: LiveMediaAccess,
  source: LiveSource,
  events: LiveMediaEvents,
  onError: (error: unknown) => void,
  view: LiveView = { video: () => null },
): LiveBroadcast {
  const room = new Room({ dynacast: true, stopLocalTrackOnUnpublish: false, adaptiveStream: true });
  const session = openRoom(room, access, events, onError);
  const sound = playback(room, view, events);
  const cast = publisher(room, session, source, HOST_PROFILE, onError, () =>
    events.onState('live'),
  );

  room.on(RoomEvent.Reconnecting, () => {
    if (!session.over) events.onState('reconnecting');
  });
  // Only the host's own side counts: the quality of a guest is theirs.
  room.on(RoomEvent.ConnectionQualityChanged, (quality, participant) => {
    if (session.over || !participant.isLocal) return;
    events.onQuality?.(quality === ConnectionQuality.Poor || quality === ConnectionQuality.Lost);
  });
  room.on(RoomEvent.LocalAudioSilenceDetected, () => {
    if (!session.over) events.onSilence?.();
  });
  void session.connect(cast.publish);

  return {
    replaceVideo: cast.replaceVideo,
    applyOff: cast.applyOff,
    checkSilence: cast.checkSilence,
    sync: () => {
      if (!session.over) sound.play();
    },
    close() {
      sound.close();
      session.close();
    },
  };
}
