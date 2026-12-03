// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => 'en',
}));

import type { IceConfig } from '@/lib/relay-media';
import { GroupCall } from './GroupCall';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeTrack extends EventTarget {
  stop = vi.fn();
  enabled = true;
  readyState = 'live';
  constructor(
    readonly kind: string,
    readonly deviceId = `${kind}-device`,
  ) {
    super();
  }
  getSettings() {
    return { deviceId: this.deviceId, height: 720 };
  }
  end() {
    this.readyState = 'ended';
    this.dispatchEvent(new Event('ended'));
  }
}

const makeStream = () => {
  const tracks = [new FakeTrack('video'), new FakeTrack('audio')];
  const stream = {
    tracks,
    getTracks: () => [...tracks],
    getVideoTracks: () => tracks.filter((track) => track.kind === 'video'),
    getAudioTracks: () => tracks.filter((track) => track.kind === 'audio'),
    removeTrack: (track: FakeTrack) => tracks.splice(tracks.indexOf(track), 1),
    addTrack: (track: FakeTrack) => tracks.push(track),
  };
  return stream;
};

type FakeSender = {
  track: FakeTrack | null;
  params: { encodings: Array<Record<string, number>> };
  replaceTrack: ReturnType<typeof vi.fn>;
};
type FakePc = {
  config: RTCConfiguration;
  senders: FakeSender[];
  configurations: RTCConfiguration[];
  offers: Array<{ iceRestart?: boolean } | undefined>;
  ontrack: ((event: object) => void) | null;
};

let root: Root;
let host: HTMLDivElement;
let pcs: FakePc[];
let local: ReturnType<typeof makeStream>;
let reopened: ReturnType<typeof makeStream>[];
const send = vi.fn<(message: object) => boolean>();
const text = () => host.textContent ?? '';
const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

const noTranslation = {
  supported: false,
  on: false,
  setOn: () => undefined,
  translate: async () => null,
};
const profile = { nickname: 'Ana', gender: null, country: null, language: null };

async function open(ice: IceConfig) {
  await act(async () => {
    root.render(
      <GroupCall
        group={{ groupId: 'g', self: 's', members: [{ memberId: 'm1', profile }] }}
        send={send}
        onPress={() => true}
        subscribe={() => () => undefined}
        stream={local as unknown as MediaStream}
        ice={() => ice}
        translation={noTranslation}
        micOn
        camOn
        onToggleMic={() => undefined}
        onToggleCam={() => undefined}
        onLeave={() => undefined}
        mirror={false}
      />,
    );
  });
}

const RELAY: IceConfig = {
  iceServers: [{ urls: ['turn:t.example:3479'], username: 'u', credential: 'c' }],
  iceTransportPolicy: 'relay',
};

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  });
  pcs = [];
  reopened = [];
  local = makeStream();
  send.mockReset();
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn(async () => {
        const made = makeStream();
        reopened.push(made);
        return made;
      }),
    },
  });
  vi.stubGlobal(
    'RTCPeerConnection',
    class {
      senders: FakeSender[] = [];
      configurations: RTCConfiguration[] = [];
      offers: Array<{ iceRestart?: boolean } | undefined> = [];
      ontrack: ((event: object) => void) | null = null;
      connectionState = 'new';
      constructor(readonly config: RTCConfiguration) {
        pcs.push(this as unknown as FakePc);
      }
      addTrack(track: FakeTrack) {
        const sender: FakeSender & {
          getParameters: () => FakeSender['params'];
          setParameters: (next: FakeSender['params']) => Promise<void>;
        } = {
          track,
          params: { encodings: [] as Array<Record<string, number>> },
          replaceTrack: vi.fn(async (next: FakeTrack) => {
            sender.track = next;
          }),
          getParameters: () => sender.params,
          setParameters: async (next) => {
            sender.params = next;
          },
        };
        this.senders.push(sender as unknown as FakeSender);
      }
      getSenders() {
        return this.senders;
      }
      setConfiguration(config: RTCConfiguration) {
        this.configurations.push(config);
      }
      close() {}
      async createOffer(options?: { iceRestart?: boolean }) {
        this.offers.push(options);
        return { sdp: 'offer' };
      }
      async setLocalDescription() {}
    },
  );
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
    configurable: true,
    get() {
      return (this as { _src?: unknown })._src ?? null;
    },
    set(value) {
      (this as { _src?: unknown })._src = value;
    },
  });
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

describe('a group call is relayed and capped', () => {
  it('builds every link with the relay policy and max-bundle', async () => {
    await open(RELAY);
    expect(pcs[0]!.config).toEqual({
      iceServers: RELAY.iceServers,
      iceTransportPolicy: 'relay',
      bundlePolicy: 'max-bundle',
    });
  });

  it('scales each link to about 360p, 15 fps and 300 kbps, and leaves the audio alone', async () => {
    await open(RELAY);
    const [video, audio] = pcs[0]!.senders;
    expect(video!.params.encodings[0]).toEqual({
      maxBitrate: 300_000,
      maxFramerate: 15,
      scaleResolutionDownBy: 2,
    });
    expect(audio!.params.encodings).toEqual([]);
  });

  it('renews a link 30 minutes before the credentials expire, and its initiator restarts ICE', async () => {
    await open({ ...RELAY, expiresAt: Date.now() + 40 * 60_000 });
    expect(pcs[0]!.configurations).toHaveLength(0);
    await advance(11 * 60_000);
    expect(pcs[0]!.configurations).toHaveLength(1);
    expect(pcs[0]!.configurations[0]!.iceTransportPolicy).toBe('relay');
    expect(pcs[0]!.offers).toContainEqual({ iceRestart: true });
  });
});

describe('local and remote tracks in a group', () => {
  it('a local track that ends is reopened and swapped into every link', async () => {
    await open(RELAY);
    const dead = local.tracks[0]!;
    await act(async () => dead.end());
    expect(reopened).toHaveLength(1);
    expect(pcs[0]!.senders[0]!.track).toBe(reopened[0]!.tracks[0]);
    expect(text()).not.toContain('trackLost');
  });

  it('shows a notice with Retry when the device does not come back', async () => {
    await open(RELAY);
    (navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('gone'),
    );
    await act(async () => local.tracks[1]!.end());
    expect(text()).toContain('trackLostAudio');
    await act(async () => {
      [...host.querySelectorAll('button')].find((b) => b.textContent === 'trackRetry')?.click();
    });
    expect(text()).not.toContain('trackLost');
    expect(pcs[0]!.senders[1]!.track).toBe(reopened[0]!.tracks[1]);
  });

  it('shows "Video paused" on a tile whose video stays muted for 2 seconds', async () => {
    await open(RELAY);
    const track = new FakeTrack('video');
    const remote = Object.assign(new EventTarget(), { getVideoTracks: () => [track] });
    await act(async () => pcs[0]!.ontrack?.({ streams: [remote], track }));
    await act(async () => track.dispatchEvent(new Event('mute')));
    await advance(2_100);
    expect(text()).toContain('videoPaused');
    await act(async () => track.dispatchEvent(new Event('unmute')));
    expect(text()).not.toContain('videoPaused');
  });
});
