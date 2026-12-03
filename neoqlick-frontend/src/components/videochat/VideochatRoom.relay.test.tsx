// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => 'en',
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('./AdZone', () => ({ AdZone: () => null }));
vi.mock('./GroupCall', () => ({ GroupCall: () => <div>group</div> }));

import { VIDEO_CONSTRAINTS } from '@/lib/relay-media';
import { VideochatRoom } from './VideochatRoom';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeTrack extends EventTarget {
  stop = vi.fn();
  enabled = true;
  readyState = 'live';
  muted = false;
  constructor(
    readonly kind: string,
    readonly deviceId = `${kind}-device`,
  ) {
    super();
  }
  getSettings() {
    return { deviceId: this.deviceId, height: 480 };
  }
  end() {
    this.readyState = 'ended';
    this.dispatchEvent(new Event('ended'));
  }
}

const makeStream = () => {
  const tracks = [new FakeTrack('video'), new FakeTrack('audio')];
  return {
    tracks,
    stream: {
      getTracks: () => [...tracks],
      getVideoTracks: () => tracks.filter((track) => track.kind === 'video'),
      getAudioTracks: () => tracks.filter((track) => track.kind === 'audio'),
      removeTrack: vi.fn((track: FakeTrack) => {
        const index = tracks.indexOf(track);
        if (index >= 0) tracks.splice(index, 1);
      }),
      addTrack: vi.fn((track: FakeTrack) => tracks.push(track)),
    },
  };
};

class FakeSocket {
  static OPEN = 1;
  static instances: FakeSocket[] = [];
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event?: { code: number }) => void) | null = null;
  sent: string[] = [];
  constructor() {
    FakeSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
  }
  serverSays(message: object) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

type FakeSender = {
  track: FakeTrack | null;
  params: { encodings: Array<Record<string, number>> };
  replaceTrack: ReturnType<typeof vi.fn>;
};
type FakePc = {
  config: RTCConfiguration;
  senders: FakeSender[];
  configurations: RTCConfiguration[];
  restarts: number;
  connectionState: string;
  onconnectionstatechange: (() => void) | null;
  ontrack: ((event: object) => void) | null;
};

let root: Root;
let host: HTMLDivElement;
let streams: ReturnType<typeof makeStream>[];
let pcs: FakePc[];
/** Every value a video element was given as `srcObject`, in order. */
let srcSets: unknown[];
const ticket = vi.fn();
const partner = {
  nickname: null,
  gender: null,
  country: null,
  language: null,
  interests: [],
  verified: false,
};
const text = () => host.textContent ?? '';
const button = (label: string) =>
  [...host.querySelectorAll('button')].find((item) => item.textContent?.includes(label));
const says = (message: object) => act(async () => FakeSocket.instances[0]!.serverSays(message));
const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const gum = () => navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>;
const nextsSent = () =>
  FakeSocket.instances[0]!.sent.filter(
    (line) => (JSON.parse(line) as { type: string }).type === 'next',
  ).length;

const RELAY = {
  iceServers: [
    { urls: ['stun:t.example:3478'] },
    { urls: ['turn:t.example:3479?transport=udp'], username: 'user', credential: 'c1' },
  ],
  iceTransportPolicy: 'relay' as const,
};

async function call(initiator: boolean) {
  await act(async () => {
    root.render(
      <VideochatRoom wsUrl="ws://x" getTicketAction={ticket} locale="en" myInterests={[]} />,
    );
  });
  await act(async () => {
    button('start')?.click();
  });
  await says({ type: 'ready' });
  await says({ type: 'matched', initiator, partner });
  // The media connects: the call does not give up on its first seconds.
  await act(async () => {
    pcs[0]!.connectionState = 'connected';
    pcs[0]!.onconnectionstatechange?.();
  });
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  });
  streams = [];
  pcs = [];
  FakeSocket.instances = [];
  ticket.mockReset();
  ticket.mockResolvedValue({ ok: true, ticket: { ticket: 't', ...RELAY } });
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn(async () => {
        const made = makeStream();
        streams.push(made);
        return made.stream;
      }),
      enumerateDevices: vi.fn(async () => [{ kind: 'videoinput' }]),
    },
  });
  vi.stubGlobal(
    'RTCPeerConnection',
    class {
      senders: FakeSender[] = [];
      configurations: RTCConfiguration[] = [];
      restarts = 0;
      connectionState = 'new';
      signalingState = 'stable';
      onconnectionstatechange: (() => void) | null = null;
      ontrack: ((event: object) => void) | null = null;
      constructor(readonly config: RTCConfiguration) {
        pcs.push(this as unknown as FakePc);
      }
      addTrack(track: FakeTrack) {
        const sender = {
          track,
          params: { encodings: [] as Array<Record<string, number>> },
          replaceTrack: vi.fn(async (next: FakeTrack) => {
            sender.track = next;
          }),
          getParameters: () => sender.params,
          setParameters: vi.fn(async (next: typeof sender.params) => {
            sender.params = next;
          }),
        };
        this.senders.push(sender as unknown as FakeSender);
      }
      getSenders() {
        return this.senders;
      }
      setConfiguration(config: RTCConfiguration) {
        this.configurations.push(config);
      }
      restartIce() {
        this.restarts += 1;
      }
      close() {}
      async getStats() {
        return [];
      }
      async createOffer() {
        return { sdp: 'offer' };
      }
      async setLocalDescription() {}
      async setRemoteDescription() {}
      async addIceCandidate() {}
      get localDescription() {
        return { sdp: 'offer' };
      }
    },
  );
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
    configurable: true,
    get() {
      return (this as { _src?: unknown })._src ?? null;
    },
    set(value) {
      srcSets.push(value);
      (this as { _src?: unknown })._src = value;
    },
  });
  srcSets = [];
  vi.stubGlobal('WebSocket', FakeSocket);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('every connection is relayed', () => {
  it('is built with the relay policy, max-bundle and no STUN entry', async () => {
    await call(true);
    expect(pcs[0]!.config).toEqual({
      iceServers: [
        { urls: ['turn:t.example:3479?transport=udp'], username: 'user', credential: 'c1' },
      ],
      iceTransportPolicy: 'relay',
      bundlePolicy: 'max-bundle',
    });
  });

  it('a server that sends no policy still gets relay when it sent credentials', async () => {
    ticket.mockResolvedValue({ ok: true, ticket: { ticket: 't', iceServers: RELAY.iceServers } });
    await call(true);
    expect(pcs[0]!.config.iceTransportPolicy).toBe('relay');
    expect(JSON.stringify(pcs[0]!.config.iceServers)).not.toContain('stun:');
  });

  it('the next call uses the newest credentials the server sent in an ice message', async () => {
    await call(true);
    await says({
      type: 'ice',
      iceServers: [{ urls: ['turns:t.example:5349'], username: '2:tag', credential: 'c2' }],
      iceTransportPolicy: 'relay',
      expiresAt: Date.now() + 86_400_000,
    });
    await says({ type: 'matched', initiator: true, partner });
    expect(pcs).toHaveLength(2);
    expect(pcs[1]!.config.iceServers).toEqual([
      { urls: ['turns:t.example:5349'], username: '2:tag', credential: 'c2' },
    ]);
  });
});

describe('credentials renewed before they expire', () => {
  const expiringIn = (minutes: number) => ({
    ok: true,
    ticket: {
      ticket: 't',
      iceTransportPolicy: 'relay',
      iceServers: [
        {
          urls: ['turn:t.example:3479'],
          username: `${Math.floor((Date.now() + minutes * 60_000) / 1000)}:tag`,
          credential: 'old',
        },
      ],
    },
  });
  const fresh = {
    type: 'ice',
    iceServers: [{ urls: ['turn:t.example:3479'], username: '9:tag', credential: 'new' }],
    iceTransportPolicy: 'relay',
    expiresAt: Date.now() + 86_400_000,
  };

  it('the initiator sets the newest configuration and restarts ICE 30 minutes before', async () => {
    ticket.mockResolvedValue(expiringIn(40));
    await call(true);
    await says(fresh);
    await advance(9 * 60_000);
    expect(pcs[0]!.restarts).toBe(0);
    await advance(2 * 60_000);
    expect(pcs[0]!.configurations).toHaveLength(1);
    expect(pcs[0]!.configurations[0]!.iceServers).toEqual(fresh.iceServers);
    expect(pcs[0]!.configurations[0]!.iceTransportPolicy).toBe('relay');
    expect(pcs[0]!.restarts).toBe(1);
  });

  const sentSignals = () =>
    FakeSocket.instances[0]!.sent.map((line) => JSON.parse(line) as { type: string; data?: object })
      .filter((message) => message.type === 'signal')
      .map((message) => message.data);

  it('the other side sets the configuration and asks the initiator to restart', async () => {
    ticket.mockResolvedValue(expiringIn(40));
    await call(false);
    await says(fresh);
    await advance(11 * 60_000);
    expect(pcs[0]!.configurations).toHaveLength(1);
    expect(pcs[0]!.restarts).toBe(0);
    expect(sentSignals()).toContainEqual({ iceRestartRequest: true });
  });

  it('the initiator does not ask itself', async () => {
    ticket.mockResolvedValue(expiringIn(40));
    await call(true);
    await advance(11 * 60_000);
    expect(sentSignals()).not.toContainEqual({ iceRestartRequest: true });
  });

  it('the initiator restarts ICE over the newest credentials when asked', async () => {
    await call(true);
    await says(fresh);
    await says({ type: 'signal', data: { iceRestartRequest: true } });
    expect(pcs[0]!.configurations).toHaveLength(1);
    expect(pcs[0]!.configurations[0]!.iceServers).toEqual(fresh.iceServers);
    expect(pcs[0]!.restarts).toBe(1);
  });

  it('the side that did not make the offer never restarts because the other asked', async () => {
    await call(false);
    await says({ type: 'signal', data: { iceRestartRequest: true } });
    expect(pcs[0]!.configurations).toHaveLength(0);
    expect(pcs[0]!.restarts).toBe(0);
  });

  it('uses the expiry of the ticket, measured against the server clock', async () => {
    // The username says "expired long ago"; the ticket says 40 minutes left on a clock 3 hours off.
    const serverNow = Date.now() - 3 * 3_600_000;
    ticket.mockResolvedValue({
      ok: true,
      ticket: {
        ticket: 't',
        iceTransportPolicy: 'relay',
        iceServers: [{ urls: ['turn:t.example:3479'], username: '9:tag', credential: 'c' }],
        expiresAt: serverNow + 40 * 60_000,
        now: serverNow,
      },
    });
    await call(true);
    await advance(9 * 60_000);
    expect(pcs[0]!.configurations).toHaveLength(0);
    await advance(2 * 60_000);
    expect(pcs[0]!.configurations).toHaveLength(1);
    expect(pcs[0]!.restarts).toBe(1);
  });

  it('a call that ended before the time renews nothing', async () => {
    ticket.mockResolvedValue(expiringIn(40));
    await call(true);
    await says({ type: 'partner-left' });
    await advance(20 * 60_000);
    expect(pcs[0]!.configurations).toHaveLength(0);
    expect(pcs[0]!.restarts).toBe(0);
  });
});

describe('media caps', () => {
  it('asks the camera for 640x480 at 24 fps, never above 1280x720 at 30', async () => {
    await call(true);
    expect(gum().mock.calls[0]![0].video).toEqual(VIDEO_CONSTRAINTS);
    expect(VIDEO_CONSTRAINTS).toEqual({
      width: { ideal: 640, max: 1280 },
      height: { ideal: 480, max: 720 },
      frameRate: { ideal: 24, max: 30 },
    });
  });

  it('caps the video sender at 800 kbps and 24 fps on a desktop, and leaves the audio alone', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    await call(true);
    const [video, audio] = pcs[0]!.senders;
    expect(video!.params.encodings[0]).toMatchObject({ maxBitrate: 800_000, maxFramerate: 24 });
    expect(audio!.params.encodings).toEqual([]);
  });

  it("sends the browser's own offer: no editing of the SDP, so Opus stays mono (no stereo=1)", async () => {
    await call(true);
    const offers = FakeSocket.instances[0]!.sent.map(
      (line) => JSON.parse(line) as { type: string; data?: { sdp?: { sdp: string } } },
    )
      .filter((message) => message.type === 'signal' && message.data?.sdp)
      .map((message) => message.data!.sdp!.sdp);
    expect(offers).toEqual(['offer']);
    expect(offers.join('')).not.toContain('stereo=1');
  });

  it('caps it at 500 kbps on a coarse pointer', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    await call(true);
    expect(pcs[0]!.senders[0]!.params.encodings[0]).toMatchObject({ maxBitrate: 500_000 });
  });

  it('the initiator caps again once the answer is in (Firefox has no encodings before it)', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    await call(true);
    // What Firefox reports before the answer: nothing to cap.
    pcs[0]!.senders[0]!.params = { encodings: [] };
    await says({ type: 'signal', data: { sdp: { type: 'answer', sdp: 'a' } } });
    expect(pcs[0]!.senders[0]!.params.encodings[0]).toMatchObject({
      maxBitrate: 800_000,
      maxFramerate: 24,
    });
  });

  it('the side that answers caps its sender too', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    await call(false);
    const connection = pcs[0] as unknown as {
      setRemoteDescription: () => Promise<void>;
      createAnswer?: () => Promise<{ sdp: string }>;
    };
    connection.createAnswer = async () => ({ sdp: 'answer' });
    await says({ type: 'signal', data: { sdp: { type: 'offer', sdp: 'o' } } });
    expect(pcs[0]!.senders[0]!.params.encodings[0]).toMatchObject({ maxBitrate: 800_000 });
  });
});

describe('a local track that ends', () => {
  it('is opened again from the same device and swapped in without renegotiating', async () => {
    await call(true);
    const dead = streams[0]!.tracks[0]!;
    const offers = FakeSocket.instances[0]!.sent.length;
    await act(async () => dead.end());
    expect(gum()).toHaveBeenCalledTimes(2);
    expect(gum().mock.calls[1]![0]).toEqual({
      video: { ...VIDEO_CONSTRAINTS, deviceId: { exact: 'video-device' } },
      audio: false,
    });
    const sender = pcs[0]!.senders[0]!;
    expect(sender.replaceTrack).toHaveBeenCalledTimes(1);
    expect(sender.track).toBe(streams[1]!.tracks[0]);
    expect(streams[0]!.stream.removeTrack).toHaveBeenCalledWith(dead);
    expect(streams[0]!.stream.addTrack).toHaveBeenCalledWith(streams[1]!.tracks[0]);
    expect(text()).not.toContain('trackLost');
    // Nothing was negotiated again.
    expect(FakeSocket.instances[0]!.sent).toHaveLength(offers);
  });

  it('shows a notice with Retry when it cannot, and the call goes on', async () => {
    await call(true);
    // The device and the default one are both gone.
    gum().mockRejectedValueOnce(Object.assign(new Error('gone'), { name: 'NotFoundError' }));
    gum().mockRejectedValueOnce(Object.assign(new Error('gone'), { name: 'NotFoundError' }));
    await act(async () => streams[0]!.tracks[0]!.end());
    expect(text()).toContain('trackLostVideo');
    expect(button('trackRetry')).toBeDefined();
    expect(nextsSent()).toBe(0);
    expect(streams[0]!.tracks.some((track) => track.kind === 'audio')).toBe(true);
    await act(async () => {
      button('trackRetry')?.click();
    });
    expect(text()).not.toContain('trackLost');
    expect(pcs[0]!.senders[0]!.track).toBe(streams[1]!.tracks[0]);
  });

  it('a microphone that ends is reopened as audio', async () => {
    await call(true);
    await act(async () => streams[0]!.tracks[1]!.end());
    expect(gum().mock.calls[1]![0]).toEqual({
      audio: { deviceId: { exact: 'audio-device' } },
      video: false,
    });
    expect(pcs[0]!.senders[1]!.track).toBe(streams[1]!.tracks[1]);
  });

  it('coming back to the page with a dead track reopens it', async () => {
    await call(true);
    // The browser killed the track while the page was hidden and never said so.
    streams[0]!.tracks[0]!.readyState = 'ended';
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(gum()).toHaveBeenCalledTimes(2);
    expect(pcs[0]!.senders[0]!.track).toBe(streams[1]!.tracks[0]);
  });

  it('puts the stream on the self view again, so Safari does not freeze on the dead track', async () => {
    await call(true);
    srcSets = [];
    await act(async () => streams[0]!.tracks[0]!.end());
    const ours = streams[0]!.stream;
    const nullAt = srcSets.indexOf(null);
    expect(nullAt).toBeGreaterThanOrEqual(0);
    expect(srcSets[nullAt + 1]).toBe(ours);
  });

  it('a microphone that ends does not touch the self view', async () => {
    await call(true);
    srcSets = [];
    await act(async () => streams[0]!.tracks[1]!.end());
    expect(srcSets).toEqual([]);
  });

  it('is not reopened while the camera is being switched', async () => {
    (navigator.mediaDevices.enumerateDevices as ReturnType<typeof vi.fn>).mockResolvedValue([
      { kind: 'videoinput' },
      { kind: 'videoinput' },
    ]);
    await call(true);
    let open: (() => void) | undefined;
    gum().mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          open = () => {
            const made = makeStream();
            streams.push(made);
            resolve(made.stream);
          };
        }),
    );
    await act(async () => {
      button('switchCamera')?.click();
    });
    expect(gum()).toHaveBeenCalledTimes(2);
    // The switch stopped the old track; the page coming back meanwhile finds it ended.
    streams[0]!.tracks[0]!.readyState = 'ended';
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(gum()).toHaveBeenCalledTimes(2);
    await act(async () => open?.());
    expect(gum()).toHaveBeenCalledTimes(2);
    expect(pcs[0]!.senders[0]!.track).toBe(streams[1]!.tracks[0]);
  });

  it('visibility with live tracks asks for nothing', async () => {
    await call(true);
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(gum()).toHaveBeenCalledTimes(1);
  });
});

describe('a ticket that the server cannot give', () => {
  const start = async () => {
    await act(async () => {
      root.render(
        <VideochatRoom wsUrl="ws://x" getTicketAction={ticket} locale="en" myInterests={[]} />,
      );
    });
    await act(async () => {
      button('start')?.click();
    });
  };

  it('a video chat without a relay says so, not the generic error', async () => {
    ticket.mockResolvedValue({ ok: false, reason: 'unavailable' });
    await start();
    expect(text()).toContain('unavailable');
    expect(text()).not.toContain('ticketError');
    expect(FakeSocket.instances).toHaveLength(0);
  });

  it('any other failure is still the generic error', async () => {
    ticket.mockResolvedValue({ ok: false, reason: 'error' });
    await start();
    expect(text()).toContain('ticketError');
    expect(text()).not.toContain('unavailable');
  });
});

describe('the remote video', () => {
  const remote = () => {
    const track = new FakeTrack('video');
    const stream = Object.assign(new EventTarget(), { getVideoTracks: () => [track] });
    return { track, stream };
  };

  it('shows "Video paused" after 2 seconds muted and hides it on unmute', async () => {
    await call(true);
    const { track, stream } = remote();
    await act(async () => pcs[0]!.ontrack?.({ streams: [stream], track }));
    await act(async () => track.dispatchEvent(new Event('mute')));
    await advance(1_900);
    expect(text()).not.toContain('videoPaused');
    await advance(200);
    expect(text()).toContain('videoPaused');
    await act(async () => track.dispatchEvent(new Event('unmute')));
    expect(text()).not.toContain('videoPaused');
  });

  it('a brief mute shows nothing', async () => {
    await call(true);
    const { track, stream } = remote();
    await act(async () => pcs[0]!.ontrack?.({ streams: [stream], track }));
    await act(async () => track.dispatchEvent(new Event('mute')));
    await advance(1_000);
    await act(async () => track.dispatchEvent(new Event('unmute')));
    await advance(5_000);
    expect(text()).not.toContain('videoPaused');
  });

  it('an ended remote track does not hang up: the call waits for signaling', async () => {
    await call(true);
    const { track, stream } = remote();
    await act(async () => pcs[0]!.ontrack?.({ streams: [stream], track }));
    const before = nextsSent();
    await advance(30_000);
    expect(nextsSent()).toBe(before);
    expect(text()).not.toContain('callFailed');
  });
});
