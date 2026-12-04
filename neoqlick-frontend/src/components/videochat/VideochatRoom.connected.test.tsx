// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, string>) =>
    values
      ? `${key}(${Object.entries(values)
          .map(([k, v]) => `${k}=${v}`)
          .join(',')})`
      : key,
  useLocale: () => 'en',
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('./AdZone', () => ({ AdZone: () => null }));
const group = vi.hoisted(() => ({ props: null as null | { onPress: (press: object) => boolean } }));
vi.mock('./GroupCall', () => ({
  GroupCall: (props: { onPress: (press: object) => boolean }) => {
    group.props = props;
    return <div>group</div>;
  },
}));

import { countryFlag } from '@/lib/videochat-options';
import { VideochatRoom } from './VideochatRoom';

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
    return { deviceId: this.deviceId };
  }
  /** The device went away: the browser ends the track and says so. */
  end() {
    this.readyState = 'ended';
    this.dispatchEvent(new Event('ended'));
  }
}
const makeStream = () => {
  const tracks: FakeTrack[] = [new FakeTrack('video'), new FakeTrack('audio')];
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

let root: Root;
let host: HTMLDivElement;
let streams: ReturnType<typeof makeStream>[];
const ticket = vi.fn();

const button = (label: string) =>
  [...host.querySelectorAll('button')].find((item) => item.textContent?.includes(label));
const click = async (label: string) => {
  await act(async () => {
    button(label)?.click();
  });
};

/** Starts the room as a person would: the camera first, then a socket the test controls. */
async function startRoom() {
  await act(async () => {
    root.render(
      <VideochatRoom wsUrl="ws://x" getTicketAction={ticket} locale="en" myInterests={[]} />,
    );
  });
  await click('start');
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  });
  streams = [];
  FakeSocket.instances = [];
  ticket.mockReset();
  ticket.mockResolvedValue({ ok: true, ticket: { ticket: 't', iceServers: [] } });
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
  vi.stubGlobal('RTCPeerConnection', class {});
  // happy-dom only takes a real MediaStream: keep whatever is assigned, as a browser does.
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
    configurable: true,
    get() {
      return (this as { _src?: unknown })._src ?? null;
    },
    set(value) {
      (this as { _src?: unknown })._src = value;
    },
  });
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

const says = (message: object) => act(async () => FakeSocket.instances[0]!.serverSays(message));
const sentTypes = () => FakeSocket.instances[0]!.sent.map((line) => JSON.parse(line).type);
const text = () => host.textContent ?? '';
const lines = () => [...host.querySelectorAll('p')].map((p) => p.textContent ?? '');
const systemLines = () => lines().filter((line) => line.startsWith('connectedWith'));
const tag = () => host.querySelector('span[class*="tag"]')?.textContent ?? '';

const match = (partner: Record<string, unknown>) => ({
  type: 'matched',
  initiator: false,
  ref: '11111111-1111-4111-8111-111111111111',
  resume: 'tok',
  partner: {
    nickname: null,
    gender: null,
    country: null,
    language: null,
    interests: [],
    verified: false,
    ...partner,
  },
});

describe('the line that opens a conversation', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'RTCPeerConnection',
      class {
        addTrack() {}
        close() {}
        async createOffer() {
          return { sdp: '' };
        }
        async setLocalDescription() {}
        async setRemoteDescription() {}
        async addIceCandidate() {}
      },
    );
  });
  const start = async () => {
    await startRoom();
    await says({ type: 'ready' });
  };

  it('names the nickname and the connection country', async () => {
    await start();
    await says(match({ nickname: 'Ana', connectedCountry: 'ES' }));
    expect(systemLines()).toEqual([
      `connectedWith(nickname=Ana,flag=${countryFlag('ES')},country=Spain)`,
    ]);
  });

  it('shows the connection country, not the one in the profile; the tag agrees', async () => {
    await start();
    await says(match({ nickname: 'Ana', country: 'FR', connectedCountry: 'ES' }));
    expect(systemLines()[0]).toContain('country=Spain');
    expect(tag()).toContain('Spain');
    expect(tag()).not.toContain('France');
  });

  it('shows no country when the API sends none, even if the profile has one', async () => {
    await start();
    await says(match({ nickname: 'Ana', country: 'FR' }));
    expect(systemLines()).toEqual(['connectedWithoutCountry(nickname=Ana)']);
    expect(tag()).not.toContain('France');
  });

  it('without a nickname uses the stranger label', async () => {
    await start();
    await says(match({ connectedCountry: 'ES' }));
    expect(systemLines()[0]).toContain('nickname=stranger');
    await says({ type: 'partner-left' });
    await says(match({}));
    expect(systemLines()).toEqual(['connectedWithoutCountry(nickname=stranger)']);
  });

  it('is announced once: it sits in the live chat log and the tag is not live', async () => {
    await start();
    await says(match({ nickname: 'Ana', connectedCountry: 'ES' }));
    const log = host.querySelector('[aria-live="polite"][class*="chatLog"]')!;
    expect(log.textContent).toContain('connectedWith');
    expect(host.querySelector('span[class*="tag"]')!.closest('[aria-live]')).toBeNull();
  });

  it('a resume does not add another line', async () => {
    await start();
    await says(match({ nickname: 'Ana', connectedCountry: 'ES' }));
    await act(async () => FakeSocket.instances[0]!.onclose?.());
    await says({ type: 'resumed', resume: 'tok2', ref: '11111111-1111-4111-8111-111111111111' });
    expect(systemLines()).toHaveLength(1);
  });

  it('a new partner (Next) gets a new line in place of the old one', async () => {
    await start();
    await says(match({ nickname: 'Ana', connectedCountry: 'ES' }));
    await says({ type: 'partner-left' });
    await says(match({ nickname: 'Bob', connectedCountry: 'FR' }));
    expect(systemLines()).toHaveLength(1);
    expect(systemLines()[0]).toContain('nickname=Bob');
  });

  it('a call with no connection country rings without one, and the match brings it', async () => {
    await start();
    const partner = { nickname: 'Ana', gender: null, country: 'FR', language: null };
    await says({ type: 'calling', callId: 'c1', partner: { ...partner, connectedCountry: null } });
    expect(text()).toContain('calling(name=Ana)');
    expect(text()).not.toContain('Spain');
    expect(text()).not.toContain('France');
    expect(systemLines()).toEqual([]);
    await says(match({ nickname: 'Ana', connectedCountry: 'ES' }));
    expect(systemLines()).toEqual([
      `connectedWith(nickname=Ana,flag=${countryFlag('ES')},country=Spain)`,
    ]);
  });

  it('is never sent over the socket', async () => {
    await start();
    await says(match({ nickname: 'Ana', connectedCountry: 'ES' }));
    expect(sentTypes()).not.toContain('chat');
    expect(FakeSocket.instances[0]!.sent.join('')).not.toContain('connectedWith');
  });

  it('a group invitation shows where the inviter connects from, not their profile country', async () => {
    await start();
    await says({
      type: 'group-invited',
      groupId: 'g',
      size: 2,
      from: {
        nickname: 'Ana',
        country: 'FR',
        connectedCountry: 'ES',
        gender: null,
        language: null,
      },
    });
    expect(text()).toContain(`Ana (${countryFlag('ES')} Spain)`);
    expect(text()).not.toContain('France');
  });

  it('a group invitation without a connection country shows only the name', async () => {
    await start();
    await says({
      type: 'group-invited',
      groupId: 'g',
      size: 2,
      from: { nickname: 'Ana', country: 'FR', gender: null, language: null },
    });
    expect(text()).toContain('name=Ana,');
    expect(text()).not.toContain('France');
  });
});
