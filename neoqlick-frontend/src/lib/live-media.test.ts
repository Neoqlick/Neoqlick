// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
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
  class LocalVideoTrack extends LocalTrack {}
  class LocalAudioTrack extends LocalTrack {}
  class Room {
    static all: Room[] = [];
    static connect: () => Promise<void> = async () => undefined;
    static publish: () => Promise<void> = async () => undefined;
    /** Every camera of a flip that was put on air, even for an instant. */
    static shown: (string | undefined)[] = [];
    listeners = new Map<string, Listener[]>();
    remoteParticipants = new Map<string, { getTrackPublication: (source: string) => unknown }>();
    published = new Map<string, LocalTrack>();
    /** Whether each track was on when it was published. */
    onAir: [string, boolean][] = [];
    connect = vi.fn(() => Room.connect());
    disconnect = vi.fn(async () => undefined);
    localParticipant = {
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

import { DisconnectReason, RoomEvent, Track } from 'livekit-client';
import { broadcastLive, LIVE_ENCODING, liveVideoCodec, lossOf, watchLive } from './live-media';

class FakeStream {
  constructor(private tracks: { kind: string }[] = []) {}
  getTracks = () => this.tracks;
  getAudioTracks = () => this.tracks.filter((track) => track.kind === 'audio');
  addTrack = (track: { kind: string }) => void this.tracks.push(track);
  removeTrack = (track: { kind: string }) =>
    void (this.tracks = this.tracks.filter((other) => other !== track));
}

const access = { url: 'wss://rtc.test', token: 'token' };
const events = { onState: vi.fn(), onLost: vi.fn() } satisfies LiveMediaEvents;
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
    const watch = watchLive(access, () => element as unknown as HTMLVideoElement, events, onError);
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
