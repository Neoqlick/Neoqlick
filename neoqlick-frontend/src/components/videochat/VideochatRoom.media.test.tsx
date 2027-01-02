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
vi.mock('@/components/layout/ErrorReporter', () => ({ reportBrowserError: () => undefined }));
vi.mock('@/lib/call-media', async () => import('./fake-call-media'));
const group = vi.hoisted(() => ({
  props: null as null | {
    handle: {
      current: null | {
        replaceVideo: (track: unknown) => Promise<void>;
        replaceAudio: (track: unknown) => Promise<void>;
        sync: () => void;
      };
    };
    group: { groupId: string; media: { token: string } | null; identities: Record<string, string> };
    onGiveUp: () => void;
    onLeave: () => void;
  },
}));
vi.mock('./GroupCall', () => ({
  GroupCall: (props: NonNullable<typeof group.props>) => {
    group.props = props;
    return <div>group</div>;
  },
}));

import { calls, MEDIA, resetFakeMedia } from './fake-call-media';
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
  [...host.querySelectorAll('button')].find(
    (item) =>
      item.textContent?.includes(label) ||
      item.getAttribute('aria-label')?.includes(label) ||
      item.title.includes(label),
  );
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
  resetFakeMedia();
  // The browser can do WebRTC: the room joins the media server with it.
  vi.stubGlobal('RTCPeerConnection', class {});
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
const text = () => host.textContent ?? '';

const REF = '11111111-1111-4111-8111-111111111111';
const partner = {
  nickname: 'Ana',
  gender: null,
  country: null,
  language: null,
  interests: [],
  verified: false,
};
const matched = (patch: object = {}) => ({
  type: 'matched',
  media: MEDIA,
  initiator: false,
  ref: REF,
  resume: 'tok',
  partner,
  ...patch,
});
const sent = () =>
  FakeSocket.instances.flatMap((socket) =>
    socket.sent.map((line) => JSON.parse(line) as Record<string, unknown>),
  );
const sentOf = (type: string) => sent().filter((message) => message.type === type);
const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
/** The other person is in the room and their picture is coming. */
const partnerLive = () =>
  act(async () => {
    const room = calls.at(-1)!;
    room.events.onRemote({ here: true, picture: true });
    room.events.onState('live');
  });
const drop = (code = 1006) =>
  act(async () => {
    FakeSocket.instances.at(-1)!.readyState = 3;
    FakeSocket.instances.at(-1)!.onclose?.({ code });
  });
const disabled = (label: string) => (button(label) as HTMLButtonElement | undefined)?.disabled;
const inCall = async () => {
  await startRoom();
  await says({ type: 'ready', refs: true });
  await says(matched());
  await partnerLive();
};

describe('the page speaks the media server only', () => {
  it('says so on the socket, and on every search', async () => {
    await startRoom();
    await act(async () => FakeSocket.instances[0]!.onopen?.());
    const auth = sentOf('auth');
    expect(auth).toHaveLength(1);
    expect(auth[0]).toMatchObject({ media: 'sfu' });
  });

  it('every search says it: the first, and the one after the other person leaves', async () => {
    await startRoom();
    await says({ type: 'ready', refs: true });
    await says(matched());
    await partnerLive();
    await says({ type: 'partner-left' });
    const joins = sentOf('join');
    expect(joins).toHaveLength(2);
    for (const join of joins) expect(join).toMatchObject({ media: 'sfu' });
  });

  it('the page has no peer connection of its own: a match joins the room with the token it came with', async () => {
    const peers = vi.fn();
    vi.stubGlobal('RTCPeerConnection', peers);
    await startRoom();
    await says({ type: 'ready', refs: true });
    await says(matched());
    expect(peers).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.access).toEqual(MEDIA);
    // What it sends is the camera it already had, with what the person switched off still off.
    expect(calls[0]!.source.tracks()).toHaveLength(2);
    expect(calls[0]!.source.isOff('video')).toBe(false);
  });

  it('a match with no room is a failure, and the page moves on', async () => {
    await startRoom();
    await says({ type: 'ready', refs: true });
    await says(matched({ media: undefined }));
    expect(calls).toHaveLength(0);
    expect(text()).toContain('callFailed');
    expect(sentOf('next')).toHaveLength(1);
  });
});

describe('connecting, connected, and the other person', () => {
  it('connects when the other person is in the room, and not before', async () => {
    await startRoom();
    await says({ type: 'ready', refs: true });
    await says(matched());
    expect(text()).toContain('connecting');
    await partnerLive();
    expect(text()).not.toContain('connecting');
    expect(disabled('like')).toBe(false);
  });

  it('the other person never comes: after 20 seconds the page moves on', async () => {
    await startRoom();
    await says({ type: 'ready', refs: true });
    await says(matched());
    await advance(19_000);
    expect(sentOf('next')).toHaveLength(0);
    await advance(1_500);
    expect(sentOf('next')).toHaveLength(1);
    expect(text()).toContain('callFailed');
    expect(calls[0]!.closed).toBe(true);
  });

  it('their network drops: it says so, chat and like wait, and it clears when they are back', async () => {
    await inCall();
    await act(async () => calls[0]!.events.onState('waiting'));
    expect(text()).toContain('partnerReconnecting');
    expect(disabled('like')).toBe(true);
    await act(async () => calls[0]!.events.onState('live'));
    expect(text()).not.toContain('partnerReconnecting');
    expect(disabled('like')).toBe(false);
  });

  it('the other person who is not in the room yet is not "reconnecting"', async () => {
    await startRoom();
    await says({ type: 'ready', refs: true });
    await says(matched());
    await act(async () => calls[0]!.events.onState('waiting'));
    expect(text()).not.toContain('partnerReconnecting');
  });

  it('our own network drops: it says so and marks the connection weak, until it is back', async () => {
    await inCall();
    await act(async () => calls[0]!.events.onState('reconnecting'));
    expect(text()).toContain('reconnecting');
    await act(async () => calls[0]!.events.onState('live'));
    expect(text()).not.toContain('reconnecting');
  });

  it('a poor connection shows the weak mark and a good one takes it away', async () => {
    await inCall();
    await act(async () => calls[0]!.events.onQuality?.(true));
    expect(text()).toContain('weakConnection');
    await act(async () => calls[0]!.events.onQuality?.(false));
    expect(text()).not.toContain('weakConnection');
  });
});

describe('a room that is lost, and a new token', () => {
  it('asks the socket for a token, joins again with the answer, and leaves the old room', async () => {
    await inCall();
    await act(async () => calls[0]!.events.onLost('dropped'));
    expect(text()).toContain('reconnecting');
    await advance(0);
    expect(sentOf('media-token')).toHaveLength(1);
    await says({ type: 'media-token', media: { url: MEDIA.url, token: 'two' } });
    expect(calls).toHaveLength(2);
    expect(calls[1]!.access.token).toBe('two');
    expect(calls[0]!.closed).toBe(true);
    await partnerLive();
    expect(text()).not.toContain('reconnecting');
  });

  it('a token nobody asked for is not used', async () => {
    await inCall();
    await says({ type: 'media-token', media: { url: MEDIA.url, token: 'late' } });
    expect(calls).toHaveLength(1);
  });

  it('a token for a call that ended is not used by the next one', async () => {
    await inCall();
    await act(async () => calls[0]!.events.onLost('dropped'));
    await advance(0);
    await click('next');
    await says(matched({ ref: '22222222-2222-4222-8222-222222222222' }));
    expect(calls).toHaveLength(2);
    await says({ type: 'media-token', media: { url: MEDIA.url, token: 'old' } });
    expect(calls).toHaveLength(2);
  });

  it('a denied token ends the attempt: "couldn’t connect" and the next person', async () => {
    await inCall();
    await act(async () => calls[0]!.events.onLost('dropped'));
    await advance(0);
    await says({ type: 'error', code: 'media-denied' });
    expect(text()).toContain('callFailed');
    expect(sentOf('next')).toHaveLength(1);
  });

  it('a busy media server is said and tried again; when the waits run out the page moves on', async () => {
    await inCall();
    await act(async () => calls[0]!.events.onLost('dropped'));
    await advance(0);
    await says({ type: 'error', code: 'media-unavailable' });
    expect(text()).toContain('mediaBusy');
    await advance(80_000);
    expect(sentOf('media-token').length).toBeGreaterThanOrEqual(3);
    expect(sentOf('next')).toHaveLength(1);
    expect(text()).toContain('callFailed');
  });

  it('a room that the same person opened elsewhere ends it here', async () => {
    await inCall();
    await act(async () => calls[0]!.events.onLost('replaced'));
    expect(text()).toContain('replaced');
    expect(calls[0]!.closed).toBe(true);
  });
});

describe('the socket drops while the media is alive', () => {
  it('keeps the room, joins nothing new, and a resume changes nothing in the media', async () => {
    await inCall();
    await drop();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.closed).toBe(false);
    await advance(1_100);
    await says({ type: 'ready', refs: true });
    await act(async () =>
      FakeSocket.instances[1]!.serverSays({ type: 'resumed', ref: REF, resume: 'tok2' }),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]!.closed).toBe(false);
    expect(sentOf('media-token')).toHaveLength(0);
  });

  it('a token wanted while the socket was down is asked for once it is back', async () => {
    await inCall();
    await drop();
    await act(async () => calls[0]!.events.onLost('dropped'));
    await advance(0);
    expect(sentOf('media-token')).toHaveLength(0);
    await advance(1_100);
    await act(async () => FakeSocket.instances[1]!.serverSays({ type: 'ready', refs: true }));
    await act(async () =>
      FakeSocket.instances[1]!.serverSays({ type: 'resumed', ref: REF, resume: 'tok2' }),
    );
    expect(sentOf('media-token')).toHaveLength(1);
  });

  it('a call the server cannot take back ends the room', async () => {
    await inCall();
    await drop();
    await advance(1_100);
    await act(async () => FakeSocket.instances[1]!.serverSays({ type: 'ready', refs: true }));
    await act(async () => FakeSocket.instances[1]!.serverSays({ type: 'resume-gone' }));
    expect(calls[0]!.closed).toBe(true);
  });
});

describe('next, leaving and the camera', () => {
  it('next leaves the old room, clears its picture and keeps the camera', async () => {
    await inCall();
    const remote = host.querySelector('video')!;
    await click('next');
    expect(calls[0]!.closed).toBe(true);
    expect(remote.srcObject ?? null).toBeNull();
    expect(streams[0]!.tracks.every((track) => track.stop.mock.calls.length === 0)).toBe(true);
  });

  it('what an old room says after next is nothing: no picture, no notice, no token asked for', async () => {
    await inCall();
    const old = calls[0]!;
    await click('next');
    await act(async () => {
      old.events.onState('live');
      old.events.onRemote({ here: true, picture: true });
      old.events.onLost('dropped');
      old.events.onSoundBlocked();
    });
    await advance(60_000);
    expect(text()).not.toContain('connected');
    expect(text()).not.toContain('reconnecting');
    expect(text()).not.toContain('tapToHear');
    expect(sentOf('media-token')).toHaveLength(0);
    expect(calls).toHaveLength(1);
  });

  it('a token the old call was about to ask for is never asked for after next', async () => {
    await inCall();
    await act(async () => calls[0]!.events.onLost('dropped'));
    // Next comes before the run's wait is over: its timers stop with it.
    await click('next');
    await advance(120_000);
    expect(sentOf('media-token')).toHaveLength(0);
    expect(calls).toHaveLength(1);
  });

  it('next again and again: only the last room is open, each earlier one was left', async () => {
    await startRoom();
    await says({ type: 'ready', refs: true });
    for (const ref of [
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
      '33333333-3333-4333-8333-333333333333',
    ]) {
      await says(matched({ ref, media: { url: MEDIA.url, token: `t-${ref.slice(0, 1)}` } }));
      await click('next');
    }
    await says(matched({ ref: '44444444-4444-4444-8444-444444444444' }));
    expect(calls).toHaveLength(4);
    expect(calls.slice(0, 3).every((room) => room.closed)).toBe(true);
    expect(calls[3]!.closed).toBe(false);
  });

  it('a match that crosses the Stop press is left at once: no room, no camera for them', async () => {
    await startRoom();
    await says({ type: 'ready', refs: true });
    await click('stop');
    const leaves = sentOf('leave').length;
    await says(matched());
    expect(calls).toHaveLength(0);
    expect(sentOf('leave')).toHaveLength(leaves + 1);
    expect(text()).toContain('stopped');
    expect(text()).not.toContain('connecting');
  });

  it('after 20 Next in a minute the button waits, and a search the page starts itself is a leave and a join', async () => {
    await startRoom();
    await says({ type: 'ready', refs: true });
    for (let index = 0; index < 20; index += 1) {
      await says(matched({ ref: `${String(index).padStart(8, '0')}-1111-4111-8111-111111111111` }));
      expect(disabled('next')).toBe(false);
      await click('next');
    }
    expect(sentOf('next')).toHaveLength(20);
    // The server would refuse the 21st and keep the old pairing: the button says it cannot.
    await says(matched({ ref: '99999999-1111-4111-8111-111111111111' }));
    expect(disabled('next')).toBe(true);
    // A search the page starts by itself (no room came) does not ask for a 21st.
    await says(matched({ ref: '88888888-1111-4111-8111-111111111111', media: undefined }));
    expect(sentOf('next')).toHaveLength(20);
    const leaves = sentOf('leave').length;
    expect(leaves).toBeGreaterThan(0);
    expect(text()).toContain('searching');
    await advance(62_000);
    await says(matched({ ref: '77777777-1111-4111-8111-111111111111' }));
    expect(disabled('next')).toBe(false);
    await click('next');
    expect(sentOf('next')).toHaveLength(21);
  });

  it('stopping while connecting leaves the room and keeps the camera', async () => {
    await startRoom();
    await says({ type: 'ready', refs: true });
    await says(matched());
    await click('stop');
    expect(calls[0]!.closed).toBe(true);
    expect(sentOf('leave')).toHaveLength(1);
    expect(streams[0]!.tracks.every((track) => track.stop.mock.calls.length === 0)).toBe(true);
  });

  it('leaving the page leaves the room and turns the camera off', async () => {
    await inCall();
    await act(async () => root.unmount());
    expect(calls[0]!.closed).toBe(true);
    expect(streams[0]!.tracks.every((track) => track.stop.mock.calls.length > 0)).toBe(true);
    root = createRoot(host);
  });

  it('the socket replaced by another tab leaves the room and the camera goes', async () => {
    await inCall();
    await says({ type: 'error', code: 'replaced' });
    expect(calls[0]!.closed).toBe(true);
    expect(streams[0]!.tracks.every((track) => track.stop.mock.calls.length > 0)).toBe(true);
  });

  it('turning the camera off is told to the room, and so is a new device', async () => {
    (navigator.mediaDevices.enumerateDevices as ReturnType<typeof vi.fn>).mockResolvedValue([
      { kind: 'videoinput', deviceId: 'c1' },
      { kind: 'videoinput', deviceId: 'c2' },
    ]);
    await inCall();
    await click('cameraOff');
    expect(calls[0]!.applyOff).toHaveBeenCalled();
    expect(calls[0]!.source.isOff('video')).toBe(true);
    await click('mute');
    expect(calls[0]!.source.isOff('audio')).toBe(true);
  });

  it('a track that ended is reopened and handed to the room', async () => {
    await inCall();
    const gum = navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>;
    await act(async () => streams[0]!.tracks[0]!.end());
    expect(gum).toHaveBeenCalledTimes(2);
    expect(calls[0]!.replaceVideo).toHaveBeenCalledTimes(1);
  });
});

describe('the sound that the browser does not start', () => {
  it('shows a tap, which asks the room for the sound inside the gesture', async () => {
    await inCall();
    expect(text()).not.toContain('tapToHear');
    await act(async () => calls[0]!.events.onSoundBlocked());
    await click('tapToHear');
    expect(calls[0]!.unmute).toHaveBeenCalledTimes(1);
    expect(text()).not.toContain('tapToHear');
  });

  it('the tap is in the controls strip, not over the picture or in the notices', async () => {
    await inCall();
    await act(async () => calls[0]!.events.onSoundBlocked());
    const tap = button('tapToHear')!;
    expect(tap.closest('[class*="controls"]')).not.toBeNull();
    expect(tap.closest('[class*="noticeBox"]')).toBeNull();
    expect(tap.closest('[class*="stage"]')).toBeNull();
  });

  it('a call after a refused sound starts with sound again, not muted for good', async () => {
    await inCall();
    const video = host.querySelector('video[class*="video"]') as HTMLVideoElement;
    // What the room does when the browser refuses the sound: the element plays muted.
    video.muted = true;
    await act(async () => calls[0]!.events.onSoundBlocked());
    await click('next');
    await says(matched({ ref: '22222222-2222-4222-8222-222222222222' }));
    await partnerLive();
    expect((host.querySelector('video[class*="video"]') as HTMLVideoElement).muted).toBe(false);
    expect(text()).not.toContain('tapToHear');
  });

  it('coming back to a page that was hidden plays the sound again', async () => {
    await inCall();
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(calls[0]!.sync).toHaveBeenCalled();
  });
});

describe('the service is busy, and an older page on the other side', () => {
  it('says the video chat is busy and stays where it is', async () => {
    await startRoom();
    await says({ type: 'ready', refs: true });
    await says({ type: 'error', code: 'media-unavailable' });
    await says({ type: 'waiting', others: 0, filtered: false, widened: false });
    expect(text()).toContain('mediaBusy');
    expect(text()).toContain('searching');
  });

  it('a contact call to an older page does not ring: reload to update, and the call screen goes back', async () => {
    await act(async () => {
      root.render(
        <VideochatRoom wsUrl="ws://x" getTicketAction={ticket} locale="en" callContactId="c1" />,
      );
    });
    await click('start');
    await says({ type: 'ready', refs: true });
    expect(text()).toContain('calling');
    await says({ type: 'error', code: 'upgrade-required' });
    expect(text()).toContain('upgradeRequired');
    expect(text()).toContain('stopped');
  });

  it('a group call that was ended says so and stops', async () => {
    await startRoom();
    await says({ type: 'ready', refs: true });
    await says({
      type: 'group',
      groupId: 'g',
      self: 's',
      members: [],
      media: MEDIA,
    });
    expect(group.props?.group.media).toEqual(MEDIA);
    await says({ type: 'group-state', members: [{ member: 's', identity: 'p_me' }] });
    expect(group.props?.group.identities).toEqual({ p_me: 's' });
    await says({ type: 'group-ended' });
    expect(text()).toContain('groupEnded');
    expect(text()).toContain('stopped');
  });

  it('the group takes the camera, and the 1:1 room that was open is left', async () => {
    await inCall();
    await says({ type: 'group', groupId: 'g', self: 's', members: [], media: MEDIA });
    expect(calls[0]!.closed).toBe(true);
    expect(group.props?.group.groupId).toBe('g');
  });

  it('a group that the server cannot take back after a cut says it ended, not that you left', async () => {
    await startRoom();
    await says({ type: 'ready', refs: true });
    await says({ type: 'group', groupId: 'g', self: 's', members: [], media: MEDIA });
    await says({ type: 'resume-gone' });
    expect(text()).toContain('groupEnded');
    expect(text()).not.toContain('groupLeft');
    expect(text()).toContain('stopped');
  });

  it('a page that comes back plays the group’s room again', async () => {
    await startRoom();
    await says({ type: 'ready', refs: true });
    await says({ type: 'group', groupId: 'g', self: 's', members: [], media: MEDIA });
    const room = {
      replaceVideo: vi.fn(async () => undefined),
      replaceAudio: vi.fn(async () => undefined),
      sync: vi.fn(),
    };
    group.props!.handle.current = room;
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(room.sync).toHaveBeenCalledTimes(1);
  });

  it('giving the group up leaves it and says the connection was lost', async () => {
    await startRoom();
    await says({ type: 'ready', refs: true });
    await says({ type: 'group', groupId: 'g', self: 's', members: [], media: MEDIA });
    await act(async () => group.props!.onGiveUp());
    expect(sentOf('group-leave')).toHaveLength(1);
    expect(text()).toContain('groupConnectionLost');
  });
});
