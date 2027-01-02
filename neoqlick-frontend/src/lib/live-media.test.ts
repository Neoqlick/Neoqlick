// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveMediaEvents } from './live-media';

const lk = vi.hoisted(() => {
  type Listener = (...args: unknown[]) => void;
  type Raw = { kind: string; id?: string; enabled: boolean };
  /**
   * LiveKit's own rules (2.26.3): it writes `enabled` from its mute whenever it takes a track, tells
   * the server of a mute only when it knows the track, and replaces only a published one.
   */
  class LocalTrack {
    isMuted = false;
    known = false;
    /** What the server believes: it sends nothing of a track it has as muted. */
    serverMuted: boolean | undefined;
    constructor(
      public mediaStreamTrack: Raw,
      _constraints: unknown,
      readonly isUserProvided: boolean,
    ) {
      mediaStreamTrack.enabled = true;
    }
    replaceTrack = vi.fn(async (track: Raw, _userProvided: boolean) => {
      if (!this.known) throw new Error('unable to replace an unpublished track');
      this.mediaStreamTrack = track;
      track.enabled = !this.isMuted;
      if (track.enabled) Room.shown.push(track.id);
    });
    mute = async () => this.set(true);
    unmute = async () => this.set(false);
    private set(muted: boolean) {
      if (this.isMuted === muted) return;
      this.isMuted = muted;
      this.mediaStreamTrack.enabled = !muted;
      if (this.known) this.serverMuted = muted;
    }
  }
  class LocalVideoTrack extends LocalTrack {
    /** What the sender holds: the browser's encodings, as LiveKit leaves them after publishing. */
    sender = {
      encodings: [
        { rid: 'q', scaleResolutionDownBy: 2.667 },
        { rid: 'f', scaleResolutionDownBy: 1 },
      ] as {
        rid: string;
        scaleResolutionDownBy: number;
      }[],
      getParameters() {
        return { encodings: this.encodings };
      },
      setParameters: vi.fn(async (_parameters: unknown) => undefined),
    };
  }
  class LocalAudioTrack extends LocalTrack {
    checkForSilence = vi.fn(async () => true);
  }
  class Room {
    static all: Room[] = [];
    static connect: () => Promise<void> = async () => undefined;
    static publish: () => Promise<void> = async () => undefined;
    /** Every camera of a flip that was put on air, even for an instant. */
    static shown: (string | undefined)[] = [];
    listeners = new Map<string, Listener[]>();
    remoteParticipants = new Map<
      string,
      { getTrackPublication: (source: string) => unknown; metadata?: string; identity?: string }
    >();
    published = new Map<string, LocalTrack>();
    /** Whether each track was on when it was published. */
    onAir: [string, boolean][] = [];
    connect = vi.fn(() => Room.connect());
    disconnect = vi.fn(async () => undefined);
    localParticipant = {
      /** What the server wrote about this page: its place on camera, and whether it may publish. */
      metadata: '' as string | undefined,
      permissions: { canPublish: false } as { canPublish: boolean } | undefined,
      unpublishTrack: vi.fn(async (track: LocalTrack, _stop?: boolean) => {
        for (const [source, held] of this.published)
          if (held === track) this.published.delete(source);
      }),
      publishTrack: vi.fn(async (track: LocalTrack, options: { source: string }) => {
        this.onAir.push([options.source, track.mediaStreamTrack.enabled]);
        track.serverMuted = track.isMuted;
        await Room.publish();
        track.known = true;
        this.published.set(options.source, track);
      }),
      getTrackPublication: (source: string) => this.published.get(source),
    };
    constructor(readonly options: unknown) {
      Room.all.push(this);
    }
    on(event: string, listener: Listener) {
      this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
      return this;
    }
    off(event: string, listener: Listener) {
      this.listeners.set(
        event,
        (this.listeners.get(event) ?? []).filter((other) => other !== listener),
      );
      return this;
    }
    /** LiveKit makes the connection again and publishes what it holds; the answer ends it. */
    restart() {
      for (const track of this.published.values()) {
        track.known = false;
        track.serverMuted = track.isMuted;
      }
      this.emit('reconnecting');
      return () => {
        for (const track of this.published.values()) track.known = true;
        this.emit('reconnected');
      };
    }
    emit(event: string, ...args: unknown[]) {
      for (const listener of this.listeners.get(event) ?? []) listener(...args);
    }
  }
  return { Room, LocalVideoTrack, LocalAudioTrack };
});

vi.mock('livekit-client', async (original) => ({
  ...(await original<typeof import('livekit-client')>()),
  Room: lk.Room,
  LocalVideoTrack: lk.LocalVideoTrack,
  LocalAudioTrack: lk.LocalAudioTrack,
}));

import { ConnectionQuality, DisconnectReason, RoomEvent, Track } from 'livekit-client';
import {
  broadcastLive,
  LIVE_ENCODING,
  LIVE_GUEST_ENCODING,
  LIVE_GUEST_TOP_HEIGHT,
  liveVideoCodec,
  lossOf,
  slotOf,
  watchLive,
} from './live-media';
import { joinCall } from './call-media';
import { LIVE_PERMISSION_WAIT_MS } from './live-stage';

class FakeStream {
  constructor(private tracks: { kind: string }[] = []) {}
  getTracks = () => this.tracks;
  getAudioTracks = () => this.tracks.filter((track) => track.kind === 'audio');
  addTrack = (track: { kind: string }) => void this.tracks.push(track);
  removeTrack = (track: { kind: string }) =>
    void (this.tracks = this.tracks.filter((other) => other !== track));
}

const access = { url: 'wss://rtc.test', token: 'token' };
const events = {
  onState: vi.fn(),
  onLost: vi.fn(),
  onQuality: vi.fn(),
  onSilence: vi.fn(),
} satisfies LiveMediaEvents;
const onError = vi.fn();
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const room = () => lk.Room.all.at(-1)!;

beforeEach(() => {
  vi.stubGlobal('MediaStream', FakeStream);
  vi.stubGlobal('RTCRtpSender', undefined);
  lk.Room.all = [];
  lk.Room.connect = async () => undefined;
  lk.Room.publish = async () => undefined;
  lk.Room.shown = [];
  events.onState.mockReset();
  events.onLost.mockReset();
  events.onQuality.mockReset();
  events.onSilence.mockReset();
  onError.mockReset();
});

describe('why a room ended', () => {
  it('tells another tab and a removal from a connection worth another try', () => {
    expect(lossOf(DisconnectReason.DUPLICATE_IDENTITY)).toBe('replaced');
    expect(lossOf(DisconnectReason.PARTICIPANT_REMOVED)).toBe('removed');
    for (const reason of [
      undefined,
      DisconnectReason.SERVER_SHUTDOWN,
      DisconnectReason.ROOM_DELETED,
      DisconnectReason.STATE_MISMATCH,
    ]) {
      expect(lossOf(reason)).toBe('dropped');
    }
  });
});

describe('the codec of the camera', () => {
  it('is H.264 where the browser can send it, and VP8 anywhere else', () => {
    const offer = (...mimeTypes: string[]) =>
      vi.stubGlobal('RTCRtpSender', {
        getCapabilities: () => ({ codecs: mimeTypes.map((mimeType) => ({ mimeType })) }),
      });
    expect(liveVideoCodec()).toBe('vp8');
    offer('video/VP8', 'video/H264');
    expect(liveVideoCodec()).toBe('h264');
    offer('video/VP8', 'video/rtx');
    expect(liveVideoCodec()).toBe('vp8');
  });
});

describe('sending a Live', () => {
  const raw = (kind: string, id: string) =>
    ({ kind, id, enabled: true }) as unknown as MediaStreamTrack;
  let camera: MediaStreamTrack;
  let microphone: MediaStreamTrack;
  let off: { video: boolean; audio: boolean };
  const start = () =>
    broadcastLive(
      access,
      { tracks: () => [camera, microphone], isOff: (kind) => off[kind] },
      events,
      onError,
    );
  const sent = (source: Track.Source) => room().published.get(source)!;
  beforeEach(() => {
    camera = raw('video', 'front');
    microphone = raw('audio', 'mic');
    off = { video: false, audio: false };
  });

  it('sends one camera in three sizes and one microphone, and only then is live', async () => {
    let connected = () => {};
    lk.Room.connect = () => new Promise((resolve) => (connected = resolve));
    start();
    await flush();
    expect(room().localParticipant.publishTrack).not.toHaveBeenCalled();
    connected();
    await flush();
    const [video, audio] = room().localParticipant.publishTrack.mock.calls;
    expect(video![0]).toMatchObject({ mediaStreamTrack: camera, isUserProvided: true });
    expect(video![1]).toMatchObject({
      source: Track.Source.Camera,
      videoCodec: 'vp8',
      videoEncoding: LIVE_ENCODING,
      simulcast: true,
    });
    const { videoSimulcastLayers: layers } = video![1] as unknown as {
      videoSimulcastLayers: { width: number; height: number }[];
    };
    expect(layers.map(({ width, height }) => [width, height])).toEqual([
      [180, 320],
      [360, 640],
    ]);
    expect(audio![0]).toMatchObject({ mediaStreamTrack: microphone, isUserProvided: true });
    expect(audio![1]).toMatchObject({ source: Track.Source.Microphone });
    expect(events.onState.mock.calls).toEqual([['live']]);
  });

  it('never lets the library stop the camera: the page keeps it for the next try', async () => {
    lk.Room.publish = async () => {
      throw new Error('publish failed');
    };
    start();
    await flush();
    expect(onError).toHaveBeenCalledOnce();
    expect(events.onLost.mock.calls).toEqual([['dropped']]);
    expect(room().options).toMatchObject({ stopLocalTrackOnUnpublish: false });
    expect(room().disconnect.mock.calls).toEqual([[false]]);
  });

  it('a room that cannot be opened is a loss, told once', async () => {
    lk.Room.connect = async () => {
      throw new Error('no route');
    };
    start();
    await flush();
    room().emit(RoomEvent.Disconnected, DisconnectReason.CLIENT_INITIATED);
    expect(events.onLost.mock.calls).toEqual([['dropped']]);
    expect(events.onState).not.toHaveBeenCalled();
  });

  it('changes the camera without publishing again', async () => {
    const cast = start();
    await flush();
    const next = raw('video', 'back');
    await cast.replaceVideo(next);
    expect(sent(Track.Source.Camera).replaceTrack).toHaveBeenCalledExactlyOnceWith(next, true);
    expect(room().localParticipant.publishTrack).toHaveBeenCalledTimes(2);
  });

  it('a flip under way ends with its room, by a loss or by leaving', async () => {
    for (const finish of [
      (cast: ReturnType<typeof start>) => cast.close(),
      () => room().emit('disconnected'),
    ]) {
      const cast = start();
      await flush();
      // A connection that closes under it may never answer.
      sent(Track.Source.Camera).replaceTrack.mockImplementationOnce(() => new Promise(() => {}));
      let done = false;
      void cast.replaceVideo(raw('video', 'back')).then(() => (done = true));
      await flush();
      expect(done).toBe(false);
      finish(cast);
      await flush();
      expect(done).toBe(true);
    }
  });

  it('a flip made while the first camera is being published is not lost', async () => {
    let publish = () => {};
    lk.Room.publish = () => new Promise((resolve) => (publish = resolve));
    const cast = start();
    await flush();
    const next = raw('video', 'back');
    await cast.replaceVideo(next);
    lk.Room.publish = async () => undefined;
    publish();
    await flush();
    expect(sent(Track.Source.Camera).mediaStreamTrack).toBe(next);
  });

  it('turns the camera and the microphone off and on where the viewers are, not only here', async () => {
    const cast = start();
    await flush();
    off = { video: true, audio: true };
    await cast.applyOff();
    expect(sent(Track.Source.Camera).isMuted).toBe(true);
    expect(sent(Track.Source.Microphone).isMuted).toBe(true);
    off = { video: false, audio: true };
    await cast.applyOff();
    expect(sent(Track.Source.Camera).isMuted).toBe(false);
    expect([camera.enabled, microphone.enabled]).toEqual([true, false]);
  });

  it('a flip with the camera off keeps it off', async () => {
    const cast = start();
    await flush();
    off.video = true;
    await cast.applyOff();
    const next = raw('video', 'back');
    await cast.replaceVideo(next);
    expect(sent(Track.Source.Camera).mediaStreamTrack).toBe(next);
    expect(next.enabled).toBe(false);
  });

  it('a new room after a loss never puts on air what the host had turned off', async () => {
    start();
    await flush();
    off = { video: true, audio: true };
    start();
    await flush();
    expect(room().onAir).toEqual([
      [Track.Source.Camera, false],
      [Track.Source.Microphone, false],
    ]);
    expect([camera.enabled, microphone.enabled]).toEqual([false, false]);
  });

  it('a camera that the system took away comes back when it is opened again', async () => {
    const cast = start();
    await flush();
    // What LiveKit does when the page's own track ends.
    await sent(Track.Source.Camera).mute();
    const next = raw('video', 'again');
    await cast.replaceVideo(next);
    expect(sent(Track.Source.Camera).isMuted).toBe(false);
    expect(next.enabled).toBe(true);
  });

  /** The page's buttons: the raw track at once, then the broadcast. */
  async function press(
    cast: ReturnType<typeof start>,
    kind: 'video' | 'audio',
    isOff: boolean,
    track = kind === 'video' ? camera : microphone,
  ) {
    off[kind] = isOff;
    track.enabled = !isOff;
    await cast.applyOff();
  }
  /** The page, LiveKit and its server agree on what is off. */
  function expectAgreed() {
    for (const [source, kind] of [
      [Track.Source.Camera, 'video'],
      [Track.Source.Microphone, 'audio'],
    ] as const) {
      const track = sent(source);
      expect([kind, track.isMuted, track.serverMuted, track.mediaStreamTrack.enabled]).toEqual([
        kind,
        off[kind],
        off[kind],
        !off[kind],
      ]);
    }
  }

  it.each([
    [false, true],
    [true, false],
  ])(
    'buttons pressed while it is being published (off: %s, then %s) reach the server',
    async (before, after) => {
      off = { video: before, audio: before };
      let publish = () => {};
      lk.Room.publish = () => new Promise((resolve) => (publish = resolve));
      const cast = start();
      await flush();
      await press(cast, 'video', after);
      await press(cast, 'audio', after);
      publish();
      await flush();
      publish();
      await flush();
      expectAgreed();
      expect(events.onState.mock.calls).toEqual([['live']]);
    },
  );

  it.each([
    [false, true],
    [true, false],
  ])(
    'buttons pressed while LiveKit restarts the room (off: %s, then %s) reach the server',
    async (before, after) => {
      off = { video: before, audio: before };
      const cast = start();
      await flush();
      const back = room().restart();
      await press(cast, 'video', after);
      await press(cast, 'audio', after);
      back();
      await flush();
      expectAgreed();
    },
  );

  it.each([true, false])(
    'a flip while LiveKit restarts the room is not lost (camera off: %s)',
    async (isOff) => {
      const cast = start();
      await flush();
      const back = room().restart();
      await press(cast, 'video', isOff);
      const next = raw('video', 'back');
      next.enabled = !isOff;
      await cast.replaceVideo(next);
      back();
      await flush();
      expect(sent(Track.Source.Camera).mediaStreamTrack).toBe(next);
      expectAgreed();
      // With the camera off, the new one was never on air, not even while it was being changed.
      expect(lk.Room.shown).toEqual(isOff ? [] : ['back']);
      expect(events.onLost).not.toHaveBeenCalled();
    },
  );

  it('a room that came back without the camera is lost, not live', async () => {
    start();
    await flush();
    events.onState.mockReset();
    const back = room().restart();
    room().published.delete(Track.Source.Camera);
    back();
    await flush();
    expect(events.onState.mock.calls).toEqual([['reconnecting']]);
    expect(events.onLost.mock.calls).toEqual([['dropped']]);
    expect(room().disconnect.mock.calls).toEqual([[false]]);
  });

  it('a flip that LiveKit cannot take after a restart loses the room, told once', async () => {
    const cast = start();
    await flush();
    events.onState.mockReset();
    const back = room().restart();
    await cast.replaceVideo(raw('video', 'back'));
    sent(Track.Source.Camera).replaceTrack.mockRejectedValueOnce(new Error('unpublished'));
    back();
    await flush();
    expect(onError).toHaveBeenCalledOnce();
    expect(events.onLost.mock.calls).toEqual([['dropped']]);
    expect(events.onState.mock.calls).toEqual([['reconnecting']]);
  });

  it('a second restart in the middle of a flip waits for the end of that one', async () => {
    const cast = start();
    await flush();
    events.onState.mockReset();
    const first = room().restart();
    const next = raw('video', 'back');
    await cast.replaceVideo(next);
    let taken = () => {};
    const camera = sent(Track.Source.Camera);
    camera.replaceTrack.mockImplementationOnce(async (track) => {
      await new Promise<void>((resolve) => (taken = resolve));
      camera.mediaStreamTrack = track;
      track.enabled = !camera.isMuted;
    });
    first();
    await flush();
    const second = room().restart();
    await press(cast, 'video', true, next);
    taken();
    await flush();
    expect(events.onState).not.toHaveBeenCalledWith('live');
    // LiveKit turned it on, by a mute that is behind: it is off before anything is published again.
    expect(next.enabled).toBe(false);
    second();
    await flush();
    expectAgreed();
    expect(events.onState).toHaveBeenLastCalledWith('live');
    expect(events.onLost).not.toHaveBeenCalled();
  });

  it('a room that heals before the first publication ends is live only after it', async () => {
    let publish = () => {};
    lk.Room.publish = () => new Promise((resolve) => (publish = resolve));
    start();
    await flush();
    room().emit(RoomEvent.Reconnecting);
    room().emit(RoomEvent.Reconnected);
    await flush();
    expect(events.onState.mock.calls).toEqual([['reconnecting']]);
    publish();
    await flush();
    publish();
    await flush();
    expect(events.onState).toHaveBeenLastCalledWith('live');
  });

  it('says when the room heals by itself, and nothing after it is closed', async () => {
    const cast = start();
    await flush();
    room().emit(RoomEvent.Reconnecting);
    room().emit(RoomEvent.Reconnected);
    await flush();
    expect(events.onState.mock.calls).toEqual([['live'], ['reconnecting'], ['live']]);
    cast.close();
    room().emit(RoomEvent.Reconnecting);
    room().emit(RoomEvent.Disconnected, DisconnectReason.CLIENT_INITIATED);
    expect(events.onState).toHaveBeenCalledTimes(3);
    expect(events.onLost).not.toHaveBeenCalled();
    expect(room().disconnect.mock.calls).toEqual([[false]]);
  });
});

describe('what a host hears of their own line and microphone', () => {
  const raw = (kind: string, id: string) =>
    ({ kind, id, enabled: true }) as unknown as MediaStreamTrack;
  const start = (mic = true) =>
    broadcastLive(
      access,
      {
        tracks: () => [raw('video', 'front'), ...(mic ? [raw('audio', 'mic')] : [])],
        isOff: () => false,
      },
      events,
      onError,
    );

  it('tells a poor or lost connection of the host’s own side, and when it is good again', async () => {
    start();
    await flush();
    const local = { isLocal: true };
    room().emit(RoomEvent.ConnectionQualityChanged, ConnectionQuality.Poor, local);
    room().emit(RoomEvent.ConnectionQualityChanged, ConnectionQuality.Lost, local);
    room().emit(RoomEvent.ConnectionQualityChanged, ConnectionQuality.Good, local);
    room().emit(RoomEvent.ConnectionQualityChanged, ConnectionQuality.Excellent, local);
    expect(events.onQuality.mock.calls).toEqual([[true], [true], [false], [false]]);
  });

  it('is deaf to the quality of anybody else, and to everything once it is closed', async () => {
    const cast = start();
    await flush();
    room().emit(RoomEvent.ConnectionQualityChanged, ConnectionQuality.Poor, { isLocal: false });
    expect(events.onQuality).not.toHaveBeenCalled();
    cast.close();
    room().emit(RoomEvent.ConnectionQualityChanged, ConnectionQuality.Poor, { isLocal: true });
    room().emit(RoomEvent.LocalAudioSilenceDetected);
    expect(events.onQuality).not.toHaveBeenCalled();
    expect(events.onSilence).not.toHaveBeenCalled();
  });

  it('passes on the silence LiveKit detects on the microphone it published', async () => {
    start();
    await flush();
    room().emit(RoomEvent.LocalAudioSilenceDetected);
    expect(events.onSilence).toHaveBeenCalledTimes(1);
  });

  it('asks the published microphone again: silence, sound, or nothing to ask', async () => {
    const cast = start();
    await flush();
    const microphone = room().published.get(Track.Source.Microphone) as unknown as {
      checkForSilence: ReturnType<typeof vi.fn>;
    };
    expect(await cast.checkSilence!()).toBe(true);
    microphone.checkForSilence.mockResolvedValue(false);
    expect(await cast.checkSilence!()).toBe(false);
    microphone.checkForSilence.mockRejectedValue(new Error('no'));
    expect(await cast.checkSilence!()).toBeNull();
    cast.close();
  });

  it('has no microphone to ask when none was published', async () => {
    const cast = start(false);
    await flush();
    expect(await cast.checkSilence!()).toBeNull();
  });
});

describe('watching a Live', () => {
  const sound = { kind: 'audio' };
  /** The page's element, and what LiveKit's `attach` does to it. */
  function setup() {
    const element = {
      muted: true,
      srcObject: null as FakeStream | null,
      play: vi.fn(async () => undefined),
    };
    const picture = {
      kind: Track.Kind.Video,
      attach: vi.fn((to: typeof element) => {
        to.srcObject = new FakeStream([{ kind: 'video' }]);
        to.muted = false;
      }),
      detach: vi.fn(),
    };
    const watch = watchLive(
      access,
      {
        video: (slot) => (slot === 0 ? (element as unknown as HTMLVideoElement) : null),
        source: () => null,
      },
      events,
      onError,
    );
    return { element, picture, watch };
  }
  const host = (publications: Record<string, unknown>) =>
    room().remoteParticipants.set('h_1', {
      getTrackPublication: (source) => publications[source],
    });

  it('waits for a host who is not in the room', async () => {
    setup();
    await flush();
    expect(events.onState.mock.calls).toEqual([['waiting']]);
  });

  it('says nothing while the picture of the host is on its way', async () => {
    setup();
    host({ [Track.Source.Camera]: {} });
    await flush();
    expect(events.onState).not.toHaveBeenCalled();
  });

  it('plays the picture and the sound in the page element, with the mute the person chose', async () => {
    const { element, picture } = setup();
    await flush();
    host({ [Track.Source.Microphone]: { track: { mediaStreamTrack: sound } } });
    room().emit(RoomEvent.TrackSubscribed, picture, {}, { identity: 'h_1' });
    expect(picture.attach).toHaveBeenCalledWith(element);
    expect(element.srcObject!.getAudioTracks()).toEqual([sound]);
    expect(element.muted).toBe(true);
    expect(element.play).toHaveBeenCalled();
    expect(events.onState).toHaveBeenLastCalledWith('live');

    element.muted = false;
    room().emit(RoomEvent.TrackSubscribed, { kind: Track.Kind.Audio }, {}, { identity: 'h_1' });
    expect(element.muted).toBe(false);
    expect(element.srcObject!.getAudioTracks()).toEqual([sound]);
  });

  it('neither draws nor plays anyone but the host', async () => {
    const { element, picture } = setup();
    await flush();
    const other = { kind: Track.Kind.Video, attach: vi.fn(), detach: vi.fn() };
    room().remoteParticipants.set('v_1', {
      getTrackPublication: () => ({ track: { mediaStreamTrack: { kind: 'audio' } } }),
    });
    room().emit(RoomEvent.TrackSubscribed, other, {}, { identity: 'v_1' });
    expect(other.attach).not.toHaveBeenCalled();
    expect(events.onState).toHaveBeenLastCalledWith('waiting');
    host({ [Track.Source.Microphone]: { track: { mediaStreamTrack: sound } } });
    room().emit(RoomEvent.TrackSubscribed, picture, {}, { identity: 'h_1' });
    room().emit(RoomEvent.TrackSubscribed, other, {}, { identity: 'v_1' });
    expect(other.attach).not.toHaveBeenCalled();
    expect(element.srcObject!.getAudioTracks()).toEqual([sound]);
    room().emit(RoomEvent.TrackUnsubscribed, other);
    expect(events.onState).toHaveBeenLastCalledWith('live');
  });

  it('waits again when the host goes, and lets go of the element', async () => {
    const { picture } = setup();
    await flush();
    host({});
    room().emit(RoomEvent.TrackSubscribed, picture, {}, { identity: 'h_1' });
    room().emit(RoomEvent.TrackUnsubscribed, { kind: Track.Kind.Audio });
    expect(events.onState).toHaveBeenLastCalledWith('live');
    room().emit(RoomEvent.TrackUnsubscribed, picture);
    expect(picture.detach).toHaveBeenCalled();
    expect(events.onState).toHaveBeenLastCalledWith('waiting');
  });

  it('closing it is not a loss', async () => {
    const { picture, watch } = setup();
    await flush();
    host({});
    room().emit(RoomEvent.TrackSubscribed, picture, {}, { identity: 'h_1' });
    watch.close();
    room().emit(RoomEvent.Disconnected, DisconnectReason.CLIENT_INITIATED);
    expect(picture.detach).toHaveBeenCalled();
    expect(events.onLost).not.toHaveBeenCalled();
  });

  it('tells a removal', async () => {
    setup();
    await flush();
    room().emit(RoomEvent.Disconnected, DisconnectReason.PARTICIPANT_REMOVED);
    expect(events.onLost.mock.calls).toEqual([['removed']]);
  });
});

describe('the guests of a Live in its room', () => {
  type El = { muted: boolean; srcObject: FakeStream | null; play: ReturnType<typeof vi.fn> };
  const element = (): El => ({
    muted: true,
    srcObject: null,
    play: vi.fn(async () => undefined),
  });
  const picture = () => ({
    kind: Track.Kind.Video,
    attach: vi.fn((to: El) => {
      to.srcObject = new FakeStream([{ kind: 'video' }]);
      to.muted = false;
    }),
    detach: vi.fn(),
  });
  const voice = (name: string) => ({ kind: 'audio', name });
  let places: Record<number, El>;
  let source: ReturnType<typeof makeSource> | null;
  const makeSource = () => ({
    tracks: () => [
      { kind: 'video', id: 'own-camera', enabled: true },
      { kind: 'audio', id: 'own-mic', enabled: true },
    ],
    isOff: () => false,
  });
  const onPeople = vi.fn();
  const onSelf = vi.fn();
  const onSoundBlocked = vi.fn();
  const watch = () =>
    watchLive(
      access,
      {
        video: (slot) => (places[slot] ?? null) as unknown as HTMLVideoElement | null,
        source: () => source as never,
      },
      { ...events, onPeople, onSelf, onSoundBlocked },
      onError,
    );
  const enter = (identity: string, publications: Record<string, unknown> = {}, metadata?: string) =>
    room().remoteParticipants.set(identity, {
      getTrackPublication: (kind) => publications[kind],
      metadata,
    });
  const lastPeople = () => onPeople.mock.calls.at(-1)?.[0];

  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    places = { 0: element(), 1: element(), 2: element(), 3: element() };
    source = null;
    onPeople.mockReset();
    onSelf.mockReset();
    onSoundBlocked.mockReset();
  });

  it('draws the host and each guest in the element of their place, with each one their own sound', async () => {
    watch();
    await flush();
    const [host, ana, luis] = [picture(), picture(), picture()];
    enter('h_1', { [Track.Source.Microphone]: { track: { mediaStreamTrack: voice('host') } } });
    enter(
      'v_ana',
      { [Track.Source.Microphone]: { track: { mediaStreamTrack: voice('ana') } } },
      '1',
    );
    enter(
      'v_luis',
      { [Track.Source.Microphone]: { track: { mediaStreamTrack: voice('luis') } } },
      '3',
    );
    room().emit(RoomEvent.TrackSubscribed, host, {}, { identity: 'h_1' });
    room().emit(RoomEvent.TrackSubscribed, ana, {}, { identity: 'v_ana' });
    room().emit(RoomEvent.TrackSubscribed, luis, {}, { identity: 'v_luis' });
    expect(host.attach).toHaveBeenCalledWith(places[0]);
    expect(ana.attach).toHaveBeenCalledWith(places[1]);
    expect(luis.attach).toHaveBeenCalledWith(places[3]);
    expect(places[0]!.srcObject!.getAudioTracks()).toEqual([voice('host')]);
    expect(places[1]!.srcObject!.getAudioTracks()).toEqual([voice('ana')]);
    expect(places[3]!.srcObject!.getAudioTracks()).toEqual([voice('luis')]);
    expect(places[2]!.srcObject).toBeNull();
    // The sound button of the page decides for all of them: nothing here unmutes anybody.
    expect([0, 1, 3].map((slot) => places[slot]!.muted)).toEqual([true, true, true]);
  });

  it('keeps the sound when a play is only interrupted by a new source', async () => {
    watch();
    await flush();
    const element = places[1]!;
    element.muted = false;
    element.play.mockRejectedValueOnce(new DOMException('', 'AbortError'));
    enter('v_ana', {}, '1');
    room().emit(RoomEvent.TrackSubscribed, picture(), {}, { identity: 'v_ana' });
    await flush();
    expect(element.muted).toBe(false);
    expect(element.play).toHaveBeenCalledOnce();
    expect(onSoundBlocked).not.toHaveBeenCalled();
  });

  it('keeps the voice of a person whose camera drops, and lets go of it with their place', async () => {
    watch();
    await flush();
    const ana = picture();
    enter(
      'v_ana',
      { [Track.Source.Microphone]: { track: { mediaStreamTrack: voice('ana') } } },
      '1',
    );
    room().emit(RoomEvent.TrackSubscribed, ana, {}, { identity: 'v_ana' });
    const element = places[1]!;
    // Only the camera track goes: the voice goes on, as it always did.
    room().emit(RoomEvent.TrackUnsubscribed, ana);
    expect(ana.detach).toHaveBeenCalled();
    expect(element.srcObject!.getAudioTracks()).toEqual([voice('ana')]);
    // The place is lost: the source is let go of before the audio is taken out of it.
    const stream = element.srcObject!;
    const seen: unknown[] = [];
    const remove = stream.removeTrack.bind(stream);
    stream.removeTrack = (track) => {
      seen.push(element.srcObject);
      remove(track);
    };
    room().remoteParticipants.delete('v_ana');
    room().emit(RoomEvent.ParticipantDisconnected, { identity: 'v_ana' });
    expect(seen).toEqual([null]);
    expect(element.srcObject).toBeNull();
  });

  it('lets go of the sound of a person together with their picture', async () => {
    watch();
    await flush();
    const ana = picture();
    enter(
      'v_ana',
      { [Track.Source.Microphone]: { track: { mediaStreamTrack: voice('ana') } } },
      '1',
    );
    room().emit(RoomEvent.TrackSubscribed, ana, {}, { identity: 'v_ana' });
    const element = places[1]!;
    expect(element.srcObject!.getAudioTracks()).toEqual([voice('ana')]);
    room().remoteParticipants.delete('v_ana');
    room().emit(RoomEvent.ParticipantDisconnected, { identity: 'v_ana' });
    expect(ana.detach).toHaveBeenCalled();
    expect(element.srcObject).toBeNull();
  });

  it('plays muted and tells the page when the browser refuses to play with sound', async () => {
    watch();
    await flush();
    const element = places[1]!;
    element.muted = false;
    element.play.mockRejectedValueOnce(new DOMException('', 'NotAllowedError'));
    enter('v_ana', {}, '1');
    room().emit(RoomEvent.TrackSubscribed, picture(), {}, { identity: 'v_ana' });
    await flush();
    expect(element.muted).toBe(true);
    expect(element.play).toHaveBeenCalledTimes(2);
    expect(onSoundBlocked).toHaveBeenCalledOnce();
    // A mute the person chose is not "blocked".
    onSoundBlocked.mockClear();
    const other = places[2]!;
    other.play.mockRejectedValueOnce(new DOMException('', 'NotAllowedError'));
    enter('v_luis', {}, '2');
    room().emit(RoomEvent.TrackSubscribed, picture(), {}, { identity: 'v_luis' });
    await flush();
    expect(onSoundBlocked).not.toHaveBeenCalled();
  });

  it('draws a guest whose place is written after their picture came, not before', async () => {
    watch();
    await flush();
    const ana = picture();
    enter('v_ana', {});
    room().emit(RoomEvent.TrackSubscribed, ana, {}, { identity: 'v_ana' });
    expect(ana.attach).not.toHaveBeenCalled();
    enter('v_ana', {}, '2');
    room().emit(RoomEvent.ParticipantMetadataChanged, '2', {});
    expect(ana.attach).toHaveBeenCalledWith(places[2]);
  });

  it('is told who is in the room, and whether their picture is on screen', async () => {
    watch();
    await flush();
    enter('h_1', { [Track.Source.Camera]: {} });
    enter('v_ana', {}, '1');
    room().emit(RoomEvent.ParticipantConnected, {});
    // Present, with no picture yet: a dark tile, not an absent one.
    expect(lastPeople()).toEqual([
      { slot: 0, picture: false },
      { slot: 1, picture: false },
    ]);
    const ana = picture();
    room().emit(RoomEvent.TrackSubscribed, ana, {}, { identity: 'v_ana' });
    expect(lastPeople()).toEqual([
      { slot: 0, picture: false },
      { slot: 1, picture: true },
    ]);
    // A camera she turned off is a dark tile as well.
    enter('v_ana', { [Track.Source.Camera]: { isMuted: true } }, '1');
    room().emit(RoomEvent.TrackMuted, {}, {});
    expect(lastPeople()).toEqual([
      { slot: 0, picture: false },
      { slot: 1, picture: false },
    ]);
    // And one who left is out of the list, and out of the element.
    room().remoteParticipants.delete('v_ana');
    room().emit(RoomEvent.ParticipantDisconnected, { identity: 'v_ana' });
    expect(ana.detach).toHaveBeenCalled();
    expect(lastPeople()).toEqual([{ slot: 0, picture: false }]);
  });

  it('says the same thing once: a change that changes nothing is not told', async () => {
    watch();
    await flush();
    onPeople.mockReset();
    enter('v_ana', {}, '1');
    room().emit(RoomEvent.ParticipantConnected, {});
    room().emit(RoomEvent.ParticipantConnected, {});
    room().emit(RoomEvent.TrackMuted, {}, {});
    expect(onPeople).toHaveBeenCalledOnce();
  });

  it('tells this page its own place on camera, and when it has none', async () => {
    watch();
    room().localParticipant.metadata = '2';
    await flush();
    expect(onSelf.mock.calls).toEqual([[2]]);
    room().localParticipant.metadata = '';
    room().emit(RoomEvent.ParticipantMetadataChanged, '', room().localParticipant);
    expect(onSelf.mock.calls).toEqual([[2], [null]]);
    // Somebody else's place is not this page's.
    room().emit(RoomEvent.ParticipantMetadataChanged, '1', {});
    expect(onSelf).toHaveBeenCalledTimes(2);
  });

  describe('going on camera', () => {
    const published = () => room().localParticipant.publishTrack.mock.calls;
    const allow = async () => {
      room().localParticipant.permissions = { canPublish: true };
      room().emit(RoomEvent.ParticipantPermissionsChanged, undefined, room().localParticipant);
      await flush();
    };

    it('sends nothing before the page has something to send: a viewer never publishes', async () => {
      const cast = watch();
      await flush();
      await allow();
      cast.sync();
      await flush();
      expect(published()).toEqual([]);
      expect(room().options).toMatchObject({ stopLocalTrackOnUnpublish: false });
    });

    it('sends the camera and the microphone once the server lets the page, in the size of a guest', async () => {
      const cast = watch();
      await flush();
      source = makeSource();
      cast.sync();
      await flush();
      // The permission comes with the server's update, not with the answer to "Go live".
      expect(published()).toEqual([]);
      await allow();
      const [video, audio] = published();
      expect(video![1]).toMatchObject({
        source: Track.Source.Camera,
        videoEncoding: LIVE_GUEST_ENCODING,
        simulcast: true,
      });
      const { videoSimulcastLayers: layers } = video![1] as unknown as {
        videoSimulcastLayers: { width: number; height: number }[];
      };
      expect(layers.map(({ width, height }) => [width, height])).toEqual([[270, 480]]);
      expect(video![0]).toMatchObject({ isUserProvided: true });
      expect(audio![1]).toMatchObject({ source: Track.Source.Microphone });
      // The same source again is the same turn: it is not sent a second time.
      cast.sync();
      await flush();
      expect(published()).toHaveLength(2);
    });

    it('sends the top layer at 540x960 from the camera of 720x1280, with no new camera', async () => {
      const cast = watch();
      room().localParticipant.permissions = { canPublish: true };
      await flush();
      const camera = {
        kind: 'video',
        id: 'own-camera',
        enabled: true,
        getSettings: () => ({ width: 720, height: 1280 }),
      };
      source = {
        ...makeSource(),
        tracks: () => [camera, { kind: 'audio', id: 'own-mic', enabled: true }],
      };
      cast.sync();
      await flush();
      const held = room().published.get(Track.Source.Camera) as unknown as {
        sender: {
          encodings: { rid: string; scaleResolutionDownBy: number }[];
          setParameters: ReturnType<typeof vi.fn>;
        };
      };
      const top = held.sender.encodings.find((encoding) => encoding.rid === 'f')!;
      expect(LIVE_GUEST_TOP_HEIGHT).toBe(960);
      expect(top.scaleResolutionDownBy).toBeCloseTo(1280 / 960, 5);
      expect(
        held.sender.encodings.find((encoding) => encoding.rid === 'q')!.scaleResolutionDownBy,
      ).toBeCloseTo(2.667, 3);
      expect(held.sender.setParameters).toHaveBeenCalledOnce();
    });

    it('sends at once when the page already may', async () => {
      const cast = watch();
      room().localParticipant.permissions = { canPublish: true };
      await flush();
      source = makeSource();
      cast.sync();
      await flush();
      expect(published()).toHaveLength(2);
    });

    it('a page that is a guest from the start of the room (a new ticket) sends when it is connected', async () => {
      source = makeSource();
      room_(true);
      watch();
      await flush();
      expect(published()).toHaveLength(2);
    });
    /** The next room already has the guest grant: its permission is there when it connects. */
    function room_(canPublish: boolean) {
      const original = lk.Room.connect;
      lk.Room.connect = async () => {
        room().localParticipant.permissions = { canPublish };
        await original();
      };
    }

    it('takes the camera and the microphone off the air as soon as the page has nothing to send', async () => {
      const cast = watch();
      room().localParticipant.permissions = { canPublish: true };
      await flush();
      source = makeSource();
      cast.sync();
      await flush();
      const [camera, microphone] = published().map((call) => call[0]);
      source = null;
      cast.sync();
      await flush();
      expect(room().localParticipant.unpublishTrack.mock.calls).toEqual([
        [camera, false],
        [microphone, false],
      ]);
      // The picture of the host goes on: the room is not left.
      expect(room().disconnect).not.toHaveBeenCalled();
      expect(events.onLost).not.toHaveBeenCalled();
    });

    it('leaving the room takes them off the air too, and a second turn is sent again', async () => {
      let cast = watch();
      room().localParticipant.permissions = { canPublish: true };
      await flush();
      source = makeSource();
      cast.sync();
      await flush();
      cast.close();
      await flush();
      expect(room().localParticipant.unpublishTrack).toHaveBeenCalledTimes(2);

      // Back to watching and on again in the same room: a new source is a new turn.
      source = null;
      cast = watch();
      room().localParticipant.permissions = { canPublish: true };
      await flush();
      source = makeSource();
      cast.sync();
      await flush();
      source = null;
      cast.sync();
      await flush();
      source = makeSource();
      cast.sync();
      await flush();
      expect(room().localParticipant.publishTrack).toHaveBeenCalledTimes(4);
    });

    it('a turn that ended while the permission was awaited sends nothing', async () => {
      const cast = watch();
      await flush();
      source = makeSource();
      cast.sync();
      await flush();
      source = null;
      cast.sync();
      await flush();
      await allow();
      expect(published()).toEqual([]);
    });

    it('gives up waiting for a permission that never comes, holds nothing, and sends if it comes later', async () => {
      vi.useFakeTimers();
      const cast = watch();
      await vi.advanceTimersByTimeAsync(0);
      source = makeSource();
      cast.sync();
      await vi.advanceTimersByTimeAsync(LIVE_PERMISSION_WAIT_MS + 1);
      expect(published()).toEqual([]);
      expect(events.onLost).not.toHaveBeenCalled();
      // The page is not left believing it is on the air: the same source asks again, and a later
      // grant sends what the page has.
      room().localParticipant.permissions = { canPublish: true };
      room().emit(RoomEvent.ParticipantPermissionsChanged, undefined, room().localParticipant);
      await vi.advanceTimersByTimeAsync(0);
      expect(published()).toHaveLength(2);
    });

    it('a late grant sends nothing when the page has nothing to send any more', async () => {
      vi.useFakeTimers();
      const cast = watch();
      await vi.advanceTimersByTimeAsync(0);
      source = makeSource();
      cast.sync();
      await vi.advanceTimersByTimeAsync(LIVE_PERMISSION_WAIT_MS + 1);
      source = null;
      cast.sync();
      room().localParticipant.permissions = { canPublish: true };
      room().emit(RoomEvent.ParticipantPermissionsChanged, undefined, room().localParticipant);
      await vi.advanceTimersByTimeAsync(0);
      expect(published()).toEqual([]);
    });

    it('a camera that cannot be sent is a loss, and the page tries again with a new ticket', async () => {
      const cast = watch();
      room().localParticipant.permissions = { canPublish: true };
      await flush();
      lk.Room.publish = async () => {
        throw new Error('publish failed');
      };
      source = makeSource();
      cast.sync();
      await flush();
      expect(onError).toHaveBeenCalledOnce();
      expect(events.onLost.mock.calls).toEqual([['dropped']]);
    });

    it('a late camera of a guest that fails once is sent again in the same room', async () => {
      const cast = watch();
      room().localParticipant.permissions = { canPublish: true };
      await flush();
      source = {
        tracks: () => [
          { kind: 'audio', id: 'own-mic', enabled: true } as unknown as MediaStreamTrack,
        ],
        isOff: () => false,
      } as never;
      cast.sync();
      await flush();
      expect(room().published.has(Track.Source.Camera)).toBe(false);
      lk.Room.publish = async () => {
        lk.Room.publish = async () => undefined;
        throw new Error('publish failed once');
      };
      const back = { kind: 'video', id: 'back', enabled: true } as unknown as MediaStreamTrack;
      await cast.replaceVideo(back);
      expect(room().published.get(Track.Source.Camera)!.mediaStreamTrack).toBe(back);
      expect(events.onLost).not.toHaveBeenCalled();
      expect(onError).not.toHaveBeenCalled();
    });

    it('turns the camera of a guest off and flips it like the host does', async () => {
      const cast = watch();
      room().localParticipant.permissions = { canPublish: true };
      await flush();
      let off = false;
      source = { ...makeSource(), isOff: () => off };
      cast.sync();
      await flush();
      off = true;
      await cast.applyOff();
      expect(room().published.get(Track.Source.Camera)!.isMuted).toBe(true);
      const next = { kind: 'video', id: 'back', enabled: true } as unknown as MediaStreamTrack;
      await cast.replaceVideo(next);
      expect(room().published.get(Track.Source.Camera)!.mediaStreamTrack).toBe(next);
    });
  });

  it('the host page draws and hears the guests, and not itself', async () => {
    const cast = broadcastLive(
      access,
      { tracks: () => [], isOff: () => false },
      { ...events, onPeople },
      onError,
      { video: (slot) => places[slot] as unknown as HTMLVideoElement },
    );
    await flush();
    const ana = picture();
    enter(
      'v_ana',
      { [Track.Source.Microphone]: { track: { mediaStreamTrack: voice('ana') } } },
      '1',
    );
    room().emit(RoomEvent.TrackSubscribed, ana, {}, { identity: 'v_ana' });
    expect(ana.attach).toHaveBeenCalledWith(places[1]);
    expect(places[1]!.srcObject!.getAudioTracks()).toEqual([voice('ana')]);
    expect(places[0]!.srcObject).toBeNull();
    expect(lastPeople()).toEqual([{ slot: 1, picture: true }]);
    cast.close();
    expect(ana.detach).toHaveBeenCalled();
  });
});

describe('the place of somebody in the picture', () => {
  it('is 0 for the host, the slot the server wrote for a guest, and none for anybody else', () => {
    expect(slotOf('h_abc', undefined)).toBe(0);
    expect(slotOf('h_abc', '2')).toBe(0);
    expect(slotOf('v_abc', '1')).toBe(1);
    expect(slotOf('v_abc', '3')).toBe(3);
    // A viewer has no metadata, and nothing else somebody writes is a place.
    for (const metadata of [undefined, '', '0', '4', '1.5', 'one', '-1']) {
      expect(slotOf('v_abc', metadata), String(metadata)).toBeNull();
    }
  });
});

describe('a call whose room heals while the person changes microphone', () => {
  const raw = (kind: string, id: string) =>
    ({ kind, id, enabled: true }) as unknown as MediaStreamTrack;

  it('keeps the new microphone and puts it in the room when it is back', async () => {
    const microphone = raw('audio', 'mic');
    const cast = joinCall(
      access,
      { video: () => null },
      { tracks: () => [raw('video', 'cam'), microphone], isOff: () => false },
      { onState: vi.fn(), onLost: vi.fn(), onRemote: vi.fn(), onSoundBlocked: vi.fn() },
      onError,
    );
    await flush();
    const back = room().restart();
    const next = raw('audio', 'usb');
    await cast.replaceAudio(next);
    expect(room().published.get(Track.Source.Microphone)!.replaceTrack).not.toHaveBeenCalled();
    back();
    await flush();
    expect(room().published.get(Track.Source.Microphone)!.mediaStreamTrack).toBe(next);
  });
});

describe('a camera or a microphone that comes back after the room opened', () => {
  const raw = (kind: string, id: string) =>
    ({ kind, id, enabled: true }) as unknown as MediaStreamTrack;
  const published = (source: Track.Source) =>
    room().localParticipant.publishTrack.mock.calls.filter(([, options]) => {
      return (options as { source: string }).source === source;
    });
  const call = (tracks: () => MediaStreamTrack[], off = { video: false, audio: false }) =>
    joinCall(
      access,
      { video: () => null },
      { tracks, isOff: (kind) => off[kind] },
      { onState: vi.fn(), onLost: vi.fn(), onRemote: vi.fn(), onSoundBlocked: vi.fn() },
      onError,
    );
  const live = (tracks: () => MediaStreamTrack[], off = { video: false, audio: false }) =>
    broadcastLive(access, { tracks, isOff: (kind) => off[kind] }, events, onError);

  it.each([
    ['a Live', live],
    ['a call', call],
  ])('%s: a camera missing at the start is published when it comes, once', async (_name, start) => {
    const cast = start(() => [raw('audio', 'mic')]);
    await flush();
    expect(published(Track.Source.Camera)).toHaveLength(0);
    const back = raw('video', 'back');
    await cast.replaceVideo(back);
    expect(published(Track.Source.Camera)).toHaveLength(1);
    expect(room().published.get(Track.Source.Camera)!.mediaStreamTrack).toBe(back);
  });

  it.each([
    ['a Live', live],
    ['a call', call],
  ])('%s: a camera that comes back while it is off never goes out', async (_name, start) => {
    const cast = start(() => [raw('audio', 'mic')], { video: true, audio: false });
    await flush();
    await cast.replaceVideo(raw('video', 'back'));
    expect(room().onAir.find(([source]) => source === Track.Source.Camera)).toEqual([
      Track.Source.Camera,
      false,
    ]);
    expect(room().published.get(Track.Source.Camera)!.serverMuted).toBe(true);
  });

  it('a microphone missing at the start is published when it comes (a call)', async () => {
    const cast = call(() => [raw('video', 'cam')]);
    await flush();
    expect(published(Track.Source.Microphone)).toHaveLength(0);
    const headset = raw('audio', 'headset');
    await cast.replaceAudio(headset);
    expect(published(Track.Source.Microphone)).toHaveLength(1);
    expect(room().published.get(Track.Source.Microphone)!.mediaStreamTrack).toBe(headset);
  });

  it('two that arrive together are one publication, and the last one is the camera', async () => {
    let publish = () => {};
    const cast = live(() => [raw('audio', 'mic')]);
    await flush();
    lk.Room.publish = () => new Promise((resolve) => (publish = resolve));
    const first = raw('video', 'one');
    const second = raw('video', 'two');
    const both = Promise.all([cast.replaceVideo(first), cast.replaceVideo(second)]);
    await flush();
    lk.Room.publish = async () => undefined;
    publish();
    await both;
    expect(published(Track.Source.Camera)).toHaveLength(1);
    expect(room().published.get(Track.Source.Camera)!.mediaStreamTrack).toBe(second);
  });

  it('one that comes while the first publication is under way is published after it', async () => {
    let publish = () => {};
    lk.Room.publish = () => new Promise((resolve) => (publish = resolve));
    const cast = live(() => [raw('audio', 'mic')]);
    await flush();
    const back = raw('video', 'back');
    await cast.replaceVideo(back);
    expect(published(Track.Source.Camera)).toHaveLength(0);
    lk.Room.publish = async () => undefined;
    publish();
    await flush();
    expect(room().published.get(Track.Source.Camera)!.mediaStreamTrack).toBe(back);
  });

  it('a room that closes meanwhile is left with nothing on air', async () => {
    let publish = () => {};
    const cast = live(() => [raw('audio', 'mic')]);
    await flush();
    lk.Room.publish = () => new Promise((resolve) => (publish = resolve));
    const pending = cast.replaceVideo(raw('video', 'back'));
    await flush();
    cast.close();
    publish();
    await pending;
    await flush();
    expect(room().published.has(Track.Source.Camera)).toBe(false);
  });
});

describe('a late publication and the person’s presses', () => {
  const raw = (kind: string, id: string) =>
    ({ kind, id, enabled: true }) as unknown as MediaStreamTrack;
  type Start = (
    tracks: () => MediaStreamTrack[],
    off: { video: boolean; audio: boolean },
  ) => { replaceVideo: (track: MediaStreamTrack) => Promise<void>; applyOff: () => Promise<void> };
  const live: Start = (tracks, off) =>
    broadcastLive(access, { tracks, isOff: (kind) => off[kind] }, events, onError);
  const call: Start = (tracks, off) =>
    joinCall(
      access,
      { video: () => null },
      { tracks, isOff: (kind) => off[kind] },
      { onState: vi.fn(), onLost: vi.fn(), onRemote: vi.fn(), onSoundBlocked: vi.fn() },
      onError,
    );

  describe.each([
    ['a Live', live],
    ['a call', call],
  ])('%s', (_name, start) => {
    it('turned off while the camera is being published: the others get "camera off", not black', async () => {
      const off = { video: false, audio: false };
      const cast = start(() => [raw('audio', 'mic')], off);
      await flush();
      let publish = () => {};
      lk.Room.publish = () => new Promise((resolve) => (publish = resolve));
      const late = cast.replaceVideo(raw('video', 'back'));
      await flush();
      off.video = true;
      await cast.applyOff();
      lk.Room.publish = async () => undefined;
      publish();
      await late;
      await flush();
      const sent = room().published.get(Track.Source.Camera)!;
      expect(sent.isMuted).toBe(true);
      expect(sent.serverMuted).toBe(true);
    });

    it('turned on while the camera is being published: it does go on air', async () => {
      const off = { video: true, audio: false };
      const cast = start(() => [raw('audio', 'mic')], off);
      await flush();
      let publish = () => {};
      lk.Room.publish = () => new Promise((resolve) => (publish = resolve));
      const late = cast.replaceVideo(raw('video', 'back'));
      await flush();
      off.video = false;
      await cast.applyOff();
      lk.Room.publish = async () => undefined;
      publish();
      await late;
      await flush();
      const sent = room().published.get(Track.Source.Camera)!;
      expect(sent.isMuted).toBe(false);
      expect(sent.serverMuted).toBe(false);
    });

    it('a late camera that fails once is sent again in the same room, with no loss', async () => {
      const cast = start(() => [raw('audio', 'mic')], { video: false, audio: false });
      await flush();
      lk.Room.publish = async () => {
        lk.Room.publish = async () => undefined;
        throw new Error('publish failed once');
      };
      const back = raw('video', 'back');
      await cast.replaceVideo(back);
      expect(room().published.get(Track.Source.Camera)!.mediaStreamTrack).toBe(back);
      expect(onError).not.toHaveBeenCalled();
    });

    it('a late camera that fails twice loses the room, told once, so that a new one starts clean', async () => {
      const lost = vi.fn();
      const cast =
        _name === 'a Live'
          ? broadcastLive(
              access,
              { tracks: () => [raw('audio', 'mic')], isOff: () => false },
              { ...events, onLost: lost },
              onError,
            )
          : joinCall(
              access,
              { video: () => null },
              { tracks: () => [raw('audio', 'mic')], isOff: () => false },
              { onState: vi.fn(), onLost: lost, onRemote: vi.fn(), onSoundBlocked: vi.fn() },
              onError,
            );
      await flush();
      lk.Room.publish = async () => {
        throw new Error('publish keeps failing');
      };
      await cast.replaceVideo(raw('video', 'back'));
      await flush();
      expect(onError).toHaveBeenCalledOnce();
      expect(lost.mock.calls).toEqual([['dropped']]);
    });
  });
});
