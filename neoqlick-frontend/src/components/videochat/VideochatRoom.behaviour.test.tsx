// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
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

import { VIDEO_CONSTRAINTS } from '@/lib/relay-media';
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

const text = () => host.textContent ?? '';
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
const controlsShown = () => Boolean(button('stop') ?? button('mute') ?? host.querySelector('form'));
const allStopped = (item: ReturnType<typeof makeStream>) =>
  item.tracks.every((track) => track.stop.mock.calls.length > 0);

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

describe('the room when the connection is over', () => {
  it('is live with the camera on: controls, chat and the camera held', async () => {
    await startRoom();
    expect(controlsShown()).toBe(true);
    expect(streams).toHaveLength(1);
    expect(allStopped(streams[0]!)).toBe(false);
  });

  it.each([
    ['replaced by another tab', { type: 'error', code: 'replaced' }],
    ['suspended', { type: 'suspended' }],
    ['a ticket the server refused', { type: 'error', code: 'invalid-ticket' }],
  ])(
    '%s: the camera and microphone stop and the start panel comes back',
    async (_name, message) => {
      await startRoom();
      await act(async () => FakeSocket.instances[0]!.serverSays(message));
      expect(allStopped(streams[0]!)).toBe(true);
      expect(controlsShown()).toBe(false);
      expect(host.querySelector('video')?.srcObject ?? null).toBeNull();
      expect(button('retry')).toBeDefined();
      // The self view is hidden and holds no stream.
      for (const video of host.querySelectorAll('video'))
        expect(video.srcObject ?? null).toBeNull();
    },
  );

  it('a ticket error at the start does the same', async () => {
    ticket.mockResolvedValue({ ok: false, reason: 'error' });
    await startRoom();
    expect(allStopped(streams[0]!)).toBe(true);
    expect(controlsShown()).toBe(false);
    expect(text()).toContain('retry');
  });

  it('gives up after the retries: the camera is off', async () => {
    await startRoom();
    ticket.mockResolvedValue({ ok: false, reason: 'error' });
    // The socket drops; each retry gets no ticket until the attempts are used up.
    await act(async () => FakeSocket.instances[0]!.onclose?.());
    for (let round = 0; round < 12; round++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(31_000);
      });
    }
    expect(allStopped(streams[0]!)).toBe(true);
    expect(controlsShown()).toBe(false);
    expect(text()).toContain('connectionLost');
  });

  it('Reconnect asks for the camera again and goes live', async () => {
    await startRoom();
    await act(async () => FakeSocket.instances[0]!.serverSays({ type: 'error', code: 'replaced' }));
    expect(controlsShown()).toBe(false);
    await click('retry');
    expect(streams).toHaveLength(2);
    expect(allStopped(streams[1]!)).toBe(false);
    expect(controlsShown()).toBe(true);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it.each([
    [
      'a group invitation',
      { type: 'group-invited', groupId: 'g', from: { nickname: 'sam' }, size: 3 },
    ],
    ['an incoming call', { type: 'incoming', callId: 'c', partner: { nickname: 'sam' } }],
  ])('%s does not outlive the connection', async (_name, invitation) => {
    await startRoom();
    const socket = FakeSocket.instances[0]!;
    await act(async () => socket.serverSays(invitation));
    expect(host.querySelector('[role="alertdialog"]')).not.toBeNull();
    await act(async () => socket.serverSays({ type: 'suspended' }));
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  });

  it('a double click starts once: one camera, one socket', async () => {
    await act(async () => {
      root.render(<VideochatRoom wsUrl="ws://x" getTicketAction={ticket} locale="en" />);
    });
    const gum = navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>;
    await act(async () => {
      button('start')?.click();
      button('start')?.click();
    });
    expect(gum).toHaveBeenCalledTimes(1);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('a switch still pending when the connection ends leaves its new track stopped', async () => {
    const gum = navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>;
    (navigator.mediaDevices.enumerateDevices as ReturnType<typeof vi.fn>).mockResolvedValue([
      { kind: 'videoinput' },
      { kind: 'videoinput' },
    ]);
    await startRoom();
    let release!: () => void;
    const fresh = makeStream();
    gum.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(fresh.stream);
        }),
    );
    await click('switchCamera');
    await act(async () => FakeSocket.instances[0]!.serverSays({ type: 'suspended' }));
    await act(async () => release());
    expect(fresh.tracks[0]!.stop).toHaveBeenCalled();
    expect(allStopped(streams[0]!)).toBe(true);
  });

  it('leaving the room while the camera is being asked for stops it and opens no socket', async () => {
    const gum = navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>;
    let release!: () => void;
    const late = makeStream();
    gum.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(late.stream);
        }),
    );
    await act(async () => {
      root.render(<VideochatRoom wsUrl="ws://x" getTicketAction={ticket} locale="en" />);
    });
    await click('start');
    await act(async () => root.render(<div />));
    await act(async () => release());
    expect(allStopped(late)).toBe(true);
    expect(FakeSocket.instances).toHaveLength(0);
    expect(ticket).not.toHaveBeenCalled();
  });

  it('a replaced socket that still talks does not close the new one', async () => {
    await startRoom();
    const first = FakeSocket.instances[0]!;
    // The first one drops and the room connects again.
    await act(async () => first.onclose?.());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });
    expect(FakeSocket.instances).toHaveLength(2);
    await act(async () => first.serverSays({ type: 'error', code: 'replaced' }));
    expect(controlsShown()).toBe(true);
    expect(allStopped(streams[0]!)).toBe(false);
  });

  it('a camera turned off during a pending switch stays off on the new track', async () => {
    const gum = navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>;
    (navigator.mediaDevices.enumerateDevices as ReturnType<typeof vi.fn>).mockResolvedValue([
      { kind: 'videoinput' },
      { kind: 'videoinput' },
    ]);
    await startRoom();
    let release!: () => void;
    const fresh = makeStream();
    gum.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(fresh.stream);
        }),
    );
    await click('switchCamera');
    await click('cameraOff');
    await act(async () => release());
    expect(fresh.tracks[0]!.enabled).toBe(false);
  });

  it('a ticket request that rejects (offline) ends like a ticket error: camera off, start panel', async () => {
    ticket.mockRejectedValue(new Error('offline'));
    await startRoom();
    expect(allStopped(streams[0]!)).toBe(true);
    expect(controlsShown()).toBe(false);
    expect(text()).toContain('ticketError');
  });

  it('a ticket request that rejects on a reconnect is retried, then gives up with the media off', async () => {
    await startRoom();
    ticket.mockRejectedValue(new Error('offline'));
    await act(async () => FakeSocket.instances[0]!.onclose?.());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });
    // Still retrying, camera still on.
    expect(text()).toContain('reconnecting');
    expect(allStopped(streams[0]!)).toBe(false);
    for (let round = 0; round < 12; round++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(31_000);
      });
    }
    expect(allStopped(streams[0]!)).toBe(true);
    expect(controlsShown()).toBe(false);
    expect(text()).toContain('connectionLost');
  });

  it('the start button keeps keyboard focus while the browser asks for the camera', async () => {
    const gum = navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>;
    gum.mockImplementationOnce(() => new Promise(() => undefined));
    await act(async () => {
      root.render(<VideochatRoom wsUrl="ws://x" getTicketAction={ticket} locale="en" />);
    });
    const start = button('start')!;
    start.focus();
    await act(async () => start.click());
    expect(start.hasAttribute('disabled')).toBe(false);
    expect(start.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(start);
  });
});

const says = (message: object) => act(async () => FakeSocket.instances[0]!.serverSays(message));
const joins = () =>
  FakeSocket.instances[0]!.sent.filter(
    (line) => (JSON.parse(line) as { type: string }).type === 'join',
  ).length;

describe('a block or a report that could not be saved', () => {
  it.each([
    ['block-failed', 'blockFailed'],
    ['report-failed', 'reportFailed'],
    ['report-block-failed', 'reportBlockFailed'],
  ])(
    '%s: stopped, no search, the text says to try again, Block and Report stay on',
    async (code, key) => {
      await startRoom();
      await says({ type: 'ready' });
      const before = joins();
      await says({ type: 'error', code });
      expect(text()).toContain(key);
      expect(joins()).toBe(before);
      expect(button('block')?.hasAttribute('disabled')).toBe(false);
      expect(button('report')?.hasAttribute('disabled')).toBe(false);
      // Pressing Block again asks the server for the same person (it keeps the last one).
      await click('block');
      expect(FakeSocket.instances[0]!.sent.map((line) => JSON.parse(line).type)).toContain('block');
    },
  );

  it('inside a group: out of the group, stopped, no search', async () => {
    await startRoom();
    await says({ type: 'ready' });
    await says({ type: 'group', groupId: 'g', self: 's', members: [] });
    expect(text()).toContain('group');
    const before = joins();
    await says({ type: 'error', code: 'block-failed' });
    expect(text()).not.toContain('group');
    expect(text()).toContain('blockFailed');
    expect(joins()).toBe(before);
    // Out of the group for real: a later answer is not read as one from inside a group.
    await says({ type: 'reported' });
    expect(text()).toContain('reported');
    expect(text()).not.toContain('groupReported');
  });

  it('blocked or reported while stopped shows only the notice: no search starts', async () => {
    await startRoom();
    await says({ type: 'ready' });
    await click('stop');
    const before = joins();
    await says({ type: 'blocked' });
    await says({ type: 'reported' });
    expect(joins()).toBe(before);
    expect(text()).toContain('reported');
  });

  it('the X pauses, then leaves with the camera off, and a new start searches at once', async () => {
    await startRoom();
    await says({ type: 'ready' });
    await click('stop');
    await click('leaveRoom');
    expect(controlsShown()).toBe(false);
    expect(allStopped(streams[0]!)).toBe(true);
    expect(FakeSocket.instances[0]!.readyState).toBe(3);
    await click('start');
    const again = FakeSocket.instances.at(-1)!;
    expect(again).not.toBe(FakeSocket.instances[0]);
    await act(async () => again.serverSays({ type: 'ready' }));
    expect(again.sent.map((line) => JSON.parse(line).type)).toContain('join');
    expect(button('resume')).toBeUndefined();
    expect(text()).toContain('searching');
  });

  it('blocked while searching still searches again', async () => {
    await startRoom();
    await says({ type: 'ready' });
    const before = joins();
    await says({ type: 'blocked' });
    expect(joins()).toBe(before + 1);
  });
});

describe('a report, block or like names the call it is about', () => {
  const R1 = '11111111-1111-4111-8111-111111111111';
  const R2 = '22222222-2222-4222-8222-222222222222';
  const matched = (ref?: string) => ({
    type: 'matched',
    initiator: false,
    partner: {
      nickname: null,
      gender: null,
      country: null,
      language: null,
      interests: [],
      verified: false,
    },
    ...(ref ? { ref } : {}),
  });
  const sentOf = (type: string) =>
    FakeSocket.instances[0]!.sent.map(
      (line) => JSON.parse(line) as { type: string; ref?: string; reason?: string },
    ).filter((message) => message.type === type);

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

  const submitReport = async () => {
    await act(async () => {
      host
        .querySelector('dialog[aria-labelledby="videochat-report-title"] form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
  };

  it('on a phone the chat button counts what is unread, for the person on screen only', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const chat = () => host.querySelector('button[aria-expanded]')!;
    const line = (words: string) => says({ type: 'chat', text: words });
    await startRoom();
    await says({ type: 'ready', refs: true });
    await says(matched(R1));
    expect(chat().textContent).toBe('');
    await line('one');
    await line('two');
    expect(chat().textContent).toBe('2');
    // Someone else: the chat is another one, and so is its count.
    await says({ type: 'partner-left' });
    await says(matched(R2));
    expect(chat().textContent).toBe('');
    await line('three');
    expect(chat().textContent).toBe('1');
    await act(async () => (chat() as HTMLButtonElement).click());
    expect(chat().getAttribute('aria-expanded')).toBe('true');
    expect(chat().textContent).toBe('');
  });

  it('the report sent after the person changed still names the one it was opened for', async () => {
    await startRoom();
    await says({ type: 'ready' });
    await says(matched(R1));
    await click('report');
    await says({ type: 'partner-left' });
    await says(matched(R2));
    // The dialog says the report is not about the new person, and still sends it.
    expect(text()).toContain('reportAboutPrevious');
    await submitReport();
    expect(sentOf('report')).toHaveLength(1);
    expect(sentOf('report')[0]!.ref).toBe(R1);
  });

  it('a report opened for the current person does not carry the warning', async () => {
    await startRoom();
    await says({ type: 'ready' });
    await says(matched(R1));
    await click('report');
    expect(text()).not.toContain('reportAboutPrevious');
    await submitReport();
    expect(sentOf('report')[0]!.ref).toBe(R1);
  });

  it('Like and Next name the current call; Block too, and it takes the person out at once', async () => {
    await startRoom();
    await says({ type: 'ready' });
    await says(matched(R1));
    await says(matched(R2));
    await click('like');
    expect(sentOf('like')[0]!.ref).toBe(R2);
    await click('block');
    expect(sentOf('block')[0]!.ref).toBe(R2);
    await says({ type: 'blocked', ref: R2 });
    await click('next');
    expect(sentOf('next')[0]!.ref).toBe(R2);
  });

  it('a failed block gives a retry that carries its own reference; the toolbar is not readjusted', async () => {
    await startRoom();
    await says({ type: 'ready' });
    await says(matched(R1));
    await says(matched(R2));
    await says({ type: 'error', code: 'block-failed', ref: R1 });
    await click('retryBlock');
    expect(sentOf('block')).toEqual([{ type: 'block', ref: R1 }]);
    await click('block');
    expect(sentOf('block')[1]!.ref).toBe(R2);
  });

  it('with a server that sends no reference nothing is added', async () => {
    await startRoom();
    await says({ type: 'ready' });
    await says(matched());
    await click('block');
    expect(sentOf('block')[0]).toEqual({ type: 'block' });
  });

  it('target-gone says the person is no longer available', async () => {
    await startRoom();
    await says({ type: 'ready' });
    await says(matched(R1));
    await says({ type: 'error', code: 'target-gone' });
    expect(text()).toContain('targetGone');
  });
});

describe('a report is never lost without a word', () => {
  const R1 = '11111111-1111-4111-8111-111111111111';
  const R2 = '22222222-2222-4222-8222-222222222222';
  const matched = (ref?: string) => ({
    type: 'matched',
    initiator: false,
    partner: {
      nickname: null,
      gender: null,
      country: null,
      language: null,
      interests: [],
      verified: false,
    },
    ...(ref ? { ref } : {}),
  });
  const reports = () =>
    FakeSocket.instances[0]!.sent.map(
      (line) => JSON.parse(line) as { type: string; ref?: string },
    ).filter((message) => message.type === 'report');
  const dialog = () =>
    host.querySelector<HTMLDialogElement>('dialog[aria-labelledby="videochat-report-title"]')!;
  const submit = () =>
    act(async () => {
      dialog()
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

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
      },
    );
  });

  it('a reconnect does not turn the report into one about whoever comes next', async () => {
    await startRoom();
    await says({ type: 'ready' });
    await says(matched(R1));
    await click('report');
    await says({ type: 'ready' });
    await submit();
    expect(reports()).toHaveLength(1);
    expect(reports()[0]!.ref).toBe(R1);
  });

  it('a report with no reference is not sent after the person changed', async () => {
    await startRoom();
    await says({ type: 'ready' });
    await says(matched());
    await click('report');
    await says({ type: 'partner-left' });
    await says(matched());
    await submit();
    expect(reports()).toHaveLength(0);
    expect(dialog().textContent).toContain('reportCannotSend');
  });

  it('nor after a reconnect', async () => {
    await startRoom();
    await says({ type: 'ready' });
    await says(matched());
    await click('report');
    await says({ type: 'ready' });
    await submit();
    expect(reports()).toHaveLength(0);
    expect(dialog().textContent).toContain('reportCannotSend');
  });

  it('with no reference and nobody changed it is sent as before', async () => {
    await startRoom();
    await says({ type: 'ready' });
    await says(matched());
    await click('report');
    await submit();
    expect(reports()).toHaveLength(1);
    expect(reports()[0]!.ref).toBeUndefined();
  });

  it('the dialog stays until the server answers, then closes and clears', async () => {
    await startRoom();
    await says({ type: 'ready' });
    await says(matched(R1));
    await click('report');
    const details = dialog().querySelector('textarea')!;
    details.value = 'why';
    await submit();
    expect(dialog().hasAttribute('open')).toBe(true);
    await says({ type: 'reported', ref: R1 });
    expect(dialog().hasAttribute('open')).toBe(false);
    expect(details.value).toBe('');
  });

  it.each([
    ['rate-limited', 'rateLimited'],
    ['target-gone', 'targetGone'],
    ['no-partner', 'noPartner'],
  ])('%s keeps the dialog open and says why', async (code, key) => {
    await startRoom();
    await says({ type: 'ready' });
    await says(matched(R1));
    await click('report');
    await submit();
    await says({ type: 'error', code });
    expect(dialog().hasAttribute('open')).toBe(true);
    // "Not sent, reason kept" goes only with an answer that says nothing was stored.
    expect(dialog().textContent?.includes('reportNotSent')).toBe(code === 'rate-limited');
    expect(dialog().textContent).toContain(key);
    // Sending again is possible.
    await submit();
    expect(reports()).toHaveLength(2);
  });

  it('a report that is stored but whose block failed closes the dialog', async () => {
    await startRoom();
    await says({ type: 'ready' });
    await says(matched(R1));
    await click('report');
    await submit();
    await says({ type: 'error', code: 'report-block-failed', ref: R1 });
    expect(dialog().hasAttribute('open')).toBe(false);
  });

  it('a closed socket keeps the dialog and the reason, and says it was not sent', async () => {
    await startRoom();
    await says({ type: 'ready' });
    await says(matched(R1));
    await click('report');
    FakeSocket.instances[0]!.readyState = 3;
    await submit();
    expect(dialog().hasAttribute('open')).toBe(true);
    expect(dialog().textContent).toContain('reportNotSent');
  });

  it('a reconnect while it waits for the answer says so and lets it be sent again', async () => {
    await startRoom();
    await says({ type: 'ready' });
    await says(matched(R1));
    await click('report');
    await submit();
    await says({ type: 'ready' });
    expect(dialog().textContent).toContain('reportConnection');
    await submit();
    expect(reports()).toHaveLength(2);
  });

  it('opening it again forgets the warning about an earlier person', async () => {
    await startRoom();
    await says({ type: 'ready' });
    await says(matched(R1));
    await click('report');
    await says(matched(R2));
    expect(dialog().textContent).toContain('reportAboutPrevious');
    await click('reportCancel');
    await click('report');
    expect(dialog().textContent).not.toContain('reportAboutPrevious');
  });

  it('an answer about an earlier call only says so: no search, no stop, no heart', async () => {
    await startRoom();
    await says({ type: 'ready' });
    await says(matched(R1));
    await says(matched(R2));
    const before = FakeSocket.instances[0]!.sent.filter((line) => line.includes('"join"')).length;
    await says({ type: 'reported', ref: R1 });
    await says({ type: 'blocked', ref: R1 });
    await says({ type: 'error', code: 'block-failed', ref: R1 });
    await says({ type: 'liked', ref: R1 });
    const after = FakeSocket.instances[0]!.sent.filter((line) => line.includes('"join"')).length;
    expect(after).toBe(before);
    expect(button('resume')).toBeUndefined();
    expect(button('like')?.getAttribute('aria-pressed')).toBe('false');
    await says({ type: 'liked', ref: R2 });
    expect(button('like')?.getAttribute('aria-pressed')).toBe('true');
  });
});

describe('the answer to another report does not close this one', () => {
  const R1 = '11111111-1111-4111-8111-111111111111';
  const R2 = '22222222-2222-4222-8222-222222222222';
  const matched = (ref: string) => ({
    type: 'matched',
    initiator: false,
    partner: {
      nickname: null,
      gender: null,
      country: null,
      language: null,
      interests: [],
      verified: false,
    },
    ref,
  });
  const dialog = () =>
    host.querySelector<HTMLDialogElement>('dialog[aria-labelledby="videochat-report-title"]')!;
  const submit = () =>
    act(async () => {
      dialog()
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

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
      },
    );
  });

  async function waiting() {
    await startRoom();
    await says({ type: 'ready' });
    await says(matched(R1));
    await click('report');
    await submit();
  }

  it('reported / report-block-failed / report-failed about another call leave it waiting', async () => {
    await waiting();
    await says({ type: 'reported', ref: R2 });
    await says({ type: 'error', code: 'report-block-failed', ref: R2 });
    await says({ type: 'error', code: 'report-failed', ref: R2 });
    expect(dialog().hasAttribute('open')).toBe(true);
    expect(dialog().querySelector('button[type=submit]')?.hasAttribute('disabled')).toBe(true);
    expect(dialog().textContent).not.toContain('reportFailed');
    await says({ type: 'reported', ref: R1 });
    expect(dialog().hasAttribute('open')).toBe(false);
  });

  it('it can be sent again after the dialog was closed some other way while it waited', async () => {
    await waiting();
    dialog().close();
    await click('report');
    expect(dialog().querySelector('button[type=submit]')?.hasAttribute('disabled')).toBe(false);
  });

  it('a lost connection while it waits gives the text and re-enables Send', async () => {
    await waiting();
    await act(async () => FakeSocket.instances[0]!.onclose?.());
    expect(dialog().textContent).toContain('reportConnection');
    expect(dialog().querySelector('button[type=submit]')?.hasAttribute('disabled')).toBe(false);
  });

  it('the room closing with a report waiting says only that it could not be confirmed', async () => {
    await waiting();
    await says({ type: 'error', code: 'replaced' });
    expect(text()).toContain('saveUnconfirmed');
    expect(text()).not.toContain('reportNotSent');
  });

  it('after a reconnect Block no longer names a call of the old connection', async () => {
    await startRoom();
    await says({ type: 'ready' });
    await says(matched(R1));
    await says({ type: 'ready' });
    await click('block');
    const blocks = FakeSocket.instances[0]!.sent.map(
      (line) => JSON.parse(line) as { type: string; ref?: string },
    ).filter((message) => message.type === 'block');
    expect(blocks[0]).toEqual({ type: 'block' });
  });
});

/**
 * The table. A press (Block or Report, of a call on screen or not, or of a group member), where
 * the person is when they press, and how it is answered. For each: what the room does at the
 * press, what it does when the answer comes, and what a retry carries.
 */
describe('the table: a press, where the person is, and the answer', () => {
  const R1 = '11111111-1111-4111-8111-111111111111';
  const M1 = '22222222-2222-4222-8222-222222222222';
  const CALL2 = '33333333-3333-4333-8333-333333333333';
  const peers: Array<{ closed: boolean; senders: number }> = [];
  const matched = (ref?: string) => ({
    type: 'matched',
    initiator: false,
    partner: {
      nickname: null,
      gender: null,
      country: null,
      language: null,
      interests: [],
      verified: false,
    },
    ...(ref ? { ref } : {}),
  });
  const sentAll = () =>
    FakeSocket.instances[0]!.sent.map(
      (line) => JSON.parse(line) as { type: string; ref?: string; reason?: string },
    );
  const count = (type: string) => sentAll().filter((message) => message.type === type).length;
  const view = () => (button('resume') ? 'stopped' : text().includes('group') ? 'group' : 'live');
  const submitReport = () =>
    act(async () => {
      host
        .querySelector('dialog[aria-labelledby="videochat-report-title"] form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

  beforeEach(() => {
    peers.length = 0;
    group.props = null;
    vi.stubGlobal(
      'RTCPeerConnection',
      class {
        state = { closed: false, senders: 0 };
        constructor() {
          peers.push(this.state);
        }
        addTrack() {
          this.state.senders += 1;
        }
        close() {
          this.state.closed = true;
        }
        async createOffer() {
          return { sdp: '' };
        }
        async setLocalDescription() {}
      },
    );
  });

  const WHERE = ['call', 'searching', 'ringing', 'stopped', 'group'] as const;
  type Where = (typeof WHERE)[number];
  async function enter(where: Where) {
    await startRoom();
    await says({ type: 'ready' });
    if (where === 'group') {
      await says({ type: 'group', groupId: 'g', self: 's', members: [] });
      return;
    }
    await says(matched(R1));
    if (where === 'searching' || where === 'ringing') {
      await says({ type: 'partner-left' });
    }
    if (where === 'ringing') await says({ type: 'calling', callId: CALL2, partner: {} });
    if (where === 'stopped') await click('stop');
  }
  const reasonOf = (kind: 'block' | 'report') => (kind === 'report' ? 'SPAM' : undefined);
  async function pressIt(where: Where, kind: 'block' | 'report') {
    if (where === 'group') {
      group.props!.onPress({ kind, memberId: M1, reason: reasonOf(kind) });
      await act(async () => undefined);
      return;
    }
    if (kind === 'block') {
      await click('block');
      return;
    }
    await click('report');
    await submitReport();
  }

  const PRESSES = ['block', 'report'] as const;
  const ANSWERS = [
    'ok',
    'block-failed',
    'report-failed',
    'report-block-failed',
    'target-gone',
    'rate-limited',
  ] as const;
  const cases = WHERE.flatMap((where) =>
    PRESSES.flatMap((kind) =>
      ANSWERS.filter(
        (answer) =>
          !(kind === 'block' && (answer === 'report-failed' || answer === 'report-block-failed')) &&
          !(kind === 'report' && answer === 'block-failed'),
      ).map((answer) => [where, kind, answer] as const),
    ),
  );

  it.each(cases)('pressed %s: %s, answered %s', async (where, kind, answer) => {
    await enter(where);
    const grouped = where === 'group';
    const current = where === 'call' || grouped;
    const ref = grouped ? M1 : R1;
    const viewBefore = view();
    const joinsBefore = count('join');
    const peersBefore = peers.length;

    await pressIt(where, kind);

    // At the press: sent with its reference; a call or group on screen is left at once, with no
    // peer left open and no new one made; nobody is sent to search.
    const sentType = grouped ? `group-${kind}` : kind;
    expect(sentAll().filter((m) => m.type === sentType)).toHaveLength(1);
    expect(sentAll().find((m) => m.type === sentType)!.ref).toBe(ref);
    expect(view()).toBe(current ? 'stopped' : viewBefore);
    expect(count('join')).toBe(joinsBefore);
    expect(peers.length).toBe(peersBefore);
    if (where === 'call') expect(peers.every((peer) => peer.closed)).toBe(true);
    if (grouped) expect(text()).not.toContain('group');

    const sentBefore = sentAll().length;
    const answerMessage =
      answer === 'ok'
        ? { type: kind === 'report' ? 'reported' : 'blocked', ref }
        : answer === 'target-gone' || answer === 'rate-limited'
          ? { type: 'error', code: answer }
          : { type: 'error', code: answer, ref };
    await says(answerMessage);

    if (answer === 'ok') {
      // Searching again only for a call that was on screen and not stopped by the person.
      expect(count('join')).toBe(joinsBefore + (where === 'call' ? 1 : 0));
      expect(button('retryBlock') ?? button('retryReport')).toBeUndefined();
    } else if (answer === 'target-gone' || answer === 'rate-limited') {
      // Not processed: the server still holds the person, so the room says it plainly.
      expect(count('join')).toBe(joinsBefore);
      expect(view()).toBe(current ? 'stopped' : viewBefore);
      expect(count(grouped ? 'group-leave' : 'leave')).toBe(
        (where === 'stopped' ? 1 : 0) + (current ? 1 : 0),
      );
      if (!current) expect(sentAll().length).toBe(sentBefore);
    } else {
      // It could not be saved: stopped if it was on screen, never searching, and a retry that
      // carries its own reference.
      expect(count('join')).toBe(joinsBefore);
      expect(view()).toBe(current ? 'stopped' : viewBefore);
      const label = answer === 'report-failed' ? 'retryReport' : 'retryBlock';
      expect(button(label)).toBeDefined();
      await click(label);
      const again = sentAll().filter(
        (m) => m.type === (label === 'retryBlock' ? 'block' : 'report'),
      );
      expect(again.at(-1)!.ref).toBe(ref);
      // It stays until its own answer comes, and a success is what removes it.
      expect(button(label)).toBeDefined();
      await says({ type: label === 'retryBlock' ? 'blocked' : 'reported', ref });
      expect(button(label)).toBeUndefined();
    }
  });

  it('an answer about another press does not end the wait of this one', async () => {
    await enter('call');
    await click('block');
    const joins = count('join');
    await says({ type: 'reported', ref: CALL2 });
    expect(count('join')).toBe(joins);
    await says({ type: 'blocked', ref: R1 });
    expect(count('join')).toBe(joins + 1);
  });

  it('a partner-left that crosses the press does not make the room search; the answer does', async () => {
    await enter('call');
    await click('block');
    const joins = count('join');
    await says({ type: 'partner-left' });
    expect(count('join')).toBe(joins);
    await says({ type: 'blocked', ref: R1 });
    expect(count('join')).toBe(joins + 1);
  });

  it('Report then Block of one call: the first answer leaves the wait, the second is a notice, a failure keeps its retry', async () => {
    await enter('call');
    await click('block');
    await click('report');
    await submitReport();
    const joins = count('join');
    await says({ type: 'error', code: 'report-failed', ref: R1 });
    expect(view()).toBe('stopped');
    await says({ type: 'blocked', ref: R1 });
    expect(count('join')).toBe(joins);
    expect(button('retryReport')).toBeDefined();
  });

  it("the same two in the other order: a success never hides the other one's retry", async () => {
    await enter('call');
    await click('block');
    await click('report');
    await submitReport();
    const joins = count('join');
    await says({ type: 'blocked', ref: R1 });
    expect(count('join')).toBe(joins + 1);
    await says({ type: 'error', code: 'report-failed', ref: R1 });
    expect(button('retryReport')).toBeDefined();
  });

  it('the connection drops while it is saved: after ready the room is stopped, says so, offers no retry, keeps the reason', async () => {
    await enter('call');
    await click('report');
    host
      .querySelector('dialog[aria-labelledby="videochat-report-title"] textarea')!
      .setAttribute('data-x', '1');
    (
      host.querySelector(
        'dialog[aria-labelledby="videochat-report-title"] textarea',
      ) as HTMLTextAreaElement
    ).value = 'why';
    await submitReport();
    const joins = count('join');
    await says({ type: 'ready' });
    expect(view()).toBe('stopped');
    expect(count('join')).toBe(joins);
    expect(text()).toContain('saveUnconfirmed');
    expect(button('retryBlock') ?? button('retryReport')).toBeUndefined();
    expect(text()).toContain('reasons.SPAM');
  });

  it('a call that rings while it is saved can be answered, and that leaves the wait', async () => {
    await enter('call');
    await click('block');
    await says({ type: 'incoming', callId: CALL2, partner: {} });
    await click('accept');
    const joins = count('join');
    await says({ type: 'blocked', ref: R1 });
    expect(count('join')).toBe(joins);
  });

  it('Resume while it is saved leaves the wait: the answer is only a notice', async () => {
    await enter('call');
    await click('block');
    await click('resume');
    const joins = count('join');
    await says({ type: 'blocked', ref: R1 });
    expect(count('join')).toBe(joins);
  });

  it('no answer for 60 s: stopped, said, and the retry is offered', async () => {
    await enter('call');
    await click('block');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(view()).toBe('stopped');
    expect(text()).toContain('saveUnconfirmed');
    expect(button('retryBlock')).toBeDefined();
    expect(count('join')).toBe(1);
  });

  it('the room closing while it is saved says it could not be confirmed', async () => {
    await enter('call');
    await click('report');
    await submitReport();
    await says({ type: 'error', code: 'replaced' });
    expect(text()).toContain('saveUnconfirmed');
  });

  it('with the socket closed the press does nothing to the call and says it was not sent', async () => {
    await enter('call');
    FakeSocket.instances[0]!.readyState = 3;
    await click('block');
    expect(view()).toBe('live');
    expect(text()).toContain('blockNotSent');
    expect(peers.every((peer) => peer.closed)).toBe(false);
  });

  it('an older server (no reference in the answer) is read as the answer to the press in wait', async () => {
    await enter('group');
    const joins = count('join');
    group.props!.onPress({ kind: 'block', memberId: M1 });
    await act(async () => undefined);
    await says({ type: 'blocked' });
    expect(view()).toBe('stopped');
    expect(text()).toContain('groupBlocked');
    expect(count('join')).toBe(joins);
  });
});

describe('answers that are not about the press in wait, and the late timer', () => {
  const R1 = '11111111-1111-4111-8111-111111111111';
  const R2 = '22222222-2222-4222-8222-222222222222';
  const INVITE = '44444444-4444-4444-8444-444444444444';
  const matched = (ref: string) => ({
    type: 'matched',
    initiator: false,
    partner: {
      nickname: null,
      gender: null,
      country: null,
      language: null,
      interests: [],
      verified: false,
    },
    ref,
  });
  const sentAll = () =>
    FakeSocket.instances[0]!.sent.map((line) => JSON.parse(line) as { type: string; ref?: string });
  const count = (type: string) => sentAll().filter((message) => message.type === type).length;
  const buttons = (label: string) =>
    [...host.querySelectorAll('button')].filter((item) => item.textContent === label).length;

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
      },
    );
  });

  async function saving(refs: boolean) {
    await startRoom();
    await says({ type: 'ready', ...(refs ? { refs: true } : {}) });
    await says(matched(R1));
    await click('block');
  }

  it('a block made in another app takes the blocker out of the call: the answer names no press', async () => {
    await startRoom();
    await says({ type: 'ready', refs: true });
    await says(matched(R1));
    const joins = count('join');
    await says({ type: 'blocked' });
    expect(count('join')).toBe(joins + 1);
  });

  it('a block made in another app takes the blocker out of the group: the answer names no press', async () => {
    await startRoom();
    await says({ type: 'ready', refs: true });
    await says({ type: 'group', groupId: INVITE, self: R1, members: [] });
    const joins = count('join');
    await says({ type: 'blocked' });
    expect(text()).toContain('groupBlocked');
    expect(count('join')).toBe(joins);
  });

  it('a server that names presses: an answer with no reference (a chat limited) is not the press', async () => {
    await saving(true);
    const leaves = count('leave');
    await says({ type: 'error', code: 'rate-limited' });
    expect(count('leave')).toBe(leaves);
    expect(button('retryBlock')).toBeUndefined();
    const joins = count('join');
    await says({ type: 'blocked', ref: R1 });
    expect(count('join')).toBe(joins + 1);
  });

  it('a server that names presses: one that names another press is not this one either', async () => {
    await saving(true);
    const leaves = count('leave');
    await says({ type: 'error', code: 'rate-limited', ref: R2 });
    expect(count('leave')).toBe(leaves);
  });

  it('a server that names presses: one that names this press is, and it can be sent again', async () => {
    await saving(true);
    const leaves = count('leave');
    await says({ type: 'error', code: 'rate-limited', ref: R1 });
    expect(count('leave')).toBe(leaves + 1);
    expect(button('retryBlock')).toBeDefined();
  });

  it('an older server (it does not say it names presses): any such answer is read as before', async () => {
    await saving(false);
    const leaves = count('leave');
    await says({ type: 'error', code: 'rate-limited' });
    expect(count('leave')).toBe(leaves + 1);
  });

  it('a server that names presses: a chat limited does not fail the report waiting in the dialog', async () => {
    await startRoom();
    await says({ type: 'ready', refs: true });
    await says(matched(R1));
    await click('report');
    await act(async () => {
      host
        .querySelector('dialog[aria-labelledby="videochat-report-title"] form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await says({ type: 'error', code: 'rate-limited' });
    expect(
      host
        .querySelector('dialog[aria-labelledby="videochat-report-title"] button[type=submit]')
        ?.hasAttribute('disabled'),
    ).toBe(true);
    expect(
      host.querySelector('dialog[aria-labelledby="videochat-report-title"]')?.textContent,
    ).not.toContain('rateLimited');
    await says({ type: 'error', code: 'rate-limited', ref: R1 });
    expect(
      host.querySelector('dialog[aria-labelledby="videochat-report-title"]')?.textContent,
    ).toContain('rateLimited');
  });

  it('a report that failed without its reason known is said not to be saved and offers no retry', async () => {
    await startRoom();
    await says({ type: 'ready', refs: true });
    await says(matched(R1));
    await says({ type: 'error', code: 'report-failed', ref: R2 });
    expect(text()).toContain('reportFailed');
    expect(button('retryReport')).toBeUndefined();
    expect(button('retryDismiss')).toBeUndefined();
  });

  it('a group accepted while it is saved leaves the wait', async () => {
    await saving(true);
    await says({
      type: 'group-invited',
      groupId: INVITE,
      from: { nickname: null },
      size: 1,
    });
    await click('groupJoin');
    const joins = count('join');
    await says({ type: 'blocked', ref: R1 });
    expect(count('join')).toBe(joins);
  });

  it('the tab was hidden and the 60 s timer ran late: an answer after it is a notice, not a second ending', async () => {
    await saving(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(button('resume')).toBeDefined();
    expect(buttons('retryBlock')).toBe(1);
    const joins = count('join');
    await says({ type: 'blocked', ref: R1 });
    expect(count('join')).toBe(joins);
    expect(button('retryBlock')).toBeUndefined();
    expect(button('resume')).toBeDefined();
  });

  it('a failure after the timer ran keeps one retry, not two', async () => {
    await saving(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    await says({ type: 'error', code: 'block-failed', ref: R1 });
    expect(buttons('retryBlock')).toBe(1);
  });

  it('the answer first, the timer after: the timer finds nothing to do', async () => {
    await saving(true);
    await says({ type: 'blocked', ref: R1 });
    const joins = count('join');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(count('join')).toBe(joins);
    expect(text()).not.toContain('saveUnconfirmed');
    expect(button('retryBlock')).toBeUndefined();
  });
});

describe('what the room may start by itself, and what a retry keeps until it is answered', () => {
  const R1 = '11111111-1111-4111-8111-111111111111';
  const R2 = '22222222-2222-4222-8222-222222222222';
  const CALL = '33333333-3333-4333-8333-333333333333';
  const INVITE = '44444444-4444-4444-8444-444444444444';
  const M1 = '55555555-5555-4555-8555-555555555555';
  const matched = (ref: string) => ({
    type: 'matched',
    initiator: false,
    partner: {
      nickname: null,
      gender: null,
      country: null,
      language: null,
      interests: [],
      verified: false,
    },
    ref,
  });
  const sentAll = () =>
    FakeSocket.instances[0]!.sent.map(
      (line) => JSON.parse(line) as { type: string; ref?: string; reason?: string },
    );
  const count = (type: string) => sentAll().filter((message) => message.type === type).length;
  const peers: Array<{ closed: boolean }> = [];
  const dialog = () => host.querySelector('dialog[aria-labelledby="videochat-report-title"]')!;
  const submit = () =>
    act(async () => {
      dialog()
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
  const invite = () =>
    says({ type: 'group-invited', groupId: INVITE, from: { nickname: null }, size: 1 });
  const ring = () => says({ type: 'incoming', callId: CALL, partner: { nickname: null } });

  beforeEach(() => {
    peers.length = 0;
    group.props = null;
    vi.stubGlobal(
      'RTCPeerConnection',
      class {
        state = { closed: false };
        constructor() {
          peers.push(this.state);
        }
        addTrack() {}
        close() {
          this.state.closed = true;
        }
        async createOffer() {
          return { sdp: '' };
        }
        async setLocalDescription() {}
      },
    );
  });

  async function inCall(refs = true) {
    await startRoom();
    await says({ type: 'ready', ...(refs ? { refs: true } : {}) });
    await says(matched(R1));
  }

  // --- a ring or an invitation going when the answer comes: every action, every outcome -------
  const ANSWERS = [
    'ok',
    'block-failed',
    'report-failed',
    'report-block-failed',
    'target-gone',
    'rate-limited',
  ] as const;
  const cases = (['block', 'report', 'group-block', 'group-report'] as const).flatMap((action) =>
    (['ring', 'invite'] as const).flatMap((interruption) =>
      ANSWERS.filter(
        (answer) =>
          !(
            action.endsWith('block') &&
            (answer === 'report-failed' || answer === 'report-block-failed')
          ) && !(action.endsWith('report') && answer === 'block-failed'),
      ).map((answer) => [action, interruption, answer] as const),
    ),
  );

  it.each(cases)('%s, then a %s is going: answered %s', async (action, interruption, answer) => {
    const grouped = action.startsWith('group');
    const kind = action.endsWith('block') ? 'block' : 'report';
    if (grouped) {
      await startRoom();
      await says({ type: 'ready', refs: true });
      await says({ type: 'group', groupId: 'g', self: 's', members: [] });
      group.props!.onPress({ kind, memberId: M1, reason: kind === 'report' ? 'SPAM' : undefined });
      await act(async () => undefined);
    } else {
      await inCall();
      if (kind === 'block') await click('block');
      else {
        await click('report');
        await submit();
      }
    }
    const ref = grouped ? M1 : R1;
    if (interruption === 'ring') await ring();
    else await invite();
    const joins = count('join');
    const reply =
      answer === 'ok'
        ? { type: kind === 'report' ? 'reported' : 'blocked', ref }
        : { type: 'error', code: answer, ...(answer === 'target-gone' ? {} : { ref }) };
    await says(reply);
    // Nothing starts a search while something is ringing or an invitation is being shown, and
    // what is going stays there to be answered.
    expect(count('join')).toBe(joins);
    expect(button(interruption === 'ring' ? 'accept' : 'groupJoin')).toBeDefined();
  });

  it('a partner leaving while an invitation is shown does not start a search', async () => {
    await inCall();
    await invite();
    const joins = count('join');
    await says({ type: 'partner-left' });
    expect(count('join')).toBe(joins);
    expect(button('groupJoin')).toBeDefined();
  });

  it('nor does a ready with an invitation shown', async () => {
    await inCall();
    await invite();
    const joins = count('join');
    await says({ type: 'ready', refs: true });
    expect(count('join')).toBe(joins);
  });

  it('a partner leaving with nothing else going on still starts the search', async () => {
    await inCall();
    const joins = count('join');
    await says({ type: 'partner-left' });
    expect(count('join')).toBe(joins + 1);
  });

  // --- the rest of the list -------------------------------------------------------------
  it('just reconnected, with a server that names calls: Block, Like and Report are not sent', async () => {
    await inCall();
    await says({ type: 'ready', refs: true });
    await click('block');
    await click('like');
    await click('report');
    await submit();
    expect(count('block') + count('like') + count('report')).toBe(0);
    expect(dialog().textContent).toContain('noPartner');
  });

  it('a group on screen is not left to start a search', async () => {
    await startRoom();
    await says({ type: 'ready', refs: true });
    await says({ type: 'group', groupId: 'g', self: 's', members: [] });
    const joins = count('join');
    await says({ type: 'partner-left' });
    expect(count('join')).toBe(joins);
  });

  it('a report waiting without a reference, when the room closes, says it could not be confirmed', async () => {
    await startRoom();
    await says({ type: 'ready' });
    await says({
      type: 'matched',
      initiator: false,
      partner: {
        nickname: null,
        gender: null,
        country: null,
        language: null,
        interests: [],
        verified: false,
      },
    });
    await click('report');
    await submit();
    await says({ type: 'error', code: 'replaced' });
    expect(text()).toContain('saveUnconfirmed');
  });

  it('a reconnection moves the retries to what could not be confirmed', async () => {
    await inCall();
    await says({ type: 'error', code: 'block-failed', ref: R1 });
    expect(button('retryBlock')).toBeDefined();
    await says({ type: 'ready', refs: true });
    expect(button('retryBlock')).toBeUndefined();
    expect(text()).toContain('saveUnconfirmed');
  });

  it('a press answered gone, out of the wait, is forgotten: a reconnection says nothing of it', async () => {
    await inCall();
    await click('block');
    await click('resume');
    await says({ type: 'error', code: 'target-gone', ref: R1 });
    await says({ type: 'ready', refs: true });
    expect(text()).not.toContain('saveUnconfirmed');
  });

  it('a limit answered out of the wait offers a retry; a gone call offers none', async () => {
    await inCall();
    await says(matched(R2));
    await click('stop');
    await click('block');
    await says({ type: 'error', code: 'rate-limited', ref: R2 });
    expect(button('retryBlock')).toBeDefined();
    await says({ type: 'error', code: 'target-gone', ref: R2 });
    expect(button('retryBlock')).toBeUndefined();
    expect(text()).toContain('targetGone');
  });

  it('a gone call in the wait offers no retry that cannot work', async () => {
    await inCall();
    await click('block');
    await says({ type: 'error', code: 'target-gone', ref: R1 });
    expect(button('retryBlock')).toBeUndefined();
  });

  it('60 s with the dialog waiting: it says so and Send is enabled again', async () => {
    await inCall();
    await click('report');
    await submit();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(dialog().textContent).toContain('reportTimeout');
    expect(dialog().querySelector('button[type=submit]')?.hasAttribute('disabled')).toBe(false);
  });

  it('a block without a reference from a server that names them is not the answer in wait', async () => {
    await inCall();
    await click('block');
    const joins = count('join');
    await says({ type: 'blocked' });
    expect(count('join')).toBe(joins);
    await says({ type: 'blocked', ref: R1 });
    expect(count('join')).toBe(joins + 1);
  });

  it('a retry stays until a success removes it; a limit keeps it', async () => {
    await inCall();
    await says({ type: 'error', code: 'block-failed', ref: R1 });
    await click('retryBlock');
    expect(button('retryBlock')).toBeDefined();
    await says({ type: 'error', code: 'rate-limited', ref: R1 });
    expect(button('retryBlock')).toBeDefined();
    await says({ type: 'blocked', ref: R1 });
    expect(button('retryBlock')).toBeUndefined();
  });

  it('a retry is still there just before 5 minutes', async () => {
    await inCall();
    await says({ type: 'error', code: 'block-failed', ref: R1 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000 - 1_000);
    });
    expect(button('retryBlock')).toBeDefined();
  });

  it('a retry is forgotten after 5 minutes', async () => {
    await inCall();
    await says({ type: 'error', code: 'block-failed', ref: R1 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000 + 1);
    });
    expect(button('retryBlock')).toBeUndefined();
  });

  it('after a failure and after 60 s the room stays stopped through a reconnection', async () => {
    await inCall();
    await click('block');
    await says({ type: 'error', code: 'block-failed', ref: R1 });
    await click('retryDismiss');
    const joins = count('join');
    await says({ type: 'ready', refs: true });
    expect(count('join')).toBe(joins);
  });

  /** The socket drops and the room connects again: the new socket says it is ready. */
  async function reconnect() {
    const sockets = FakeSocket.instances.length;
    await act(async () => FakeSocket.instances.at(-1)!.onclose?.());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(FakeSocket.instances.length).toBe(sockets + 1);
    const next = FakeSocket.instances.at(-1)!;
    await act(async () => next.serverSays({ type: 'ready', refs: true }));
    return next.sent.map((line) => JSON.parse(line) as { type: string });
  }

  it('a connection lost while a contact rings: the ring goes and the reconnection searches once', async () => {
    await startRoom();
    await says({ type: 'ready', refs: true });
    await ring();
    expect(button('accept')).toBeDefined();
    const sent = await reconnect();
    expect(button('accept')).toBeUndefined();
    expect(sent.filter((message) => message.type === 'join')).toHaveLength(1);
  });

  it('a connection lost while calling a contact: the reconnection searches for nobody', async () => {
    await startRoom();
    await says({ type: 'ready', refs: true });
    await says({ type: 'calling', callId: CALL, partner: { nickname: null } });
    const sent = await reconnect();
    expect(sent.filter((message) => message.type === 'join')).toHaveLength(0);
  });

  it('after 60 s without an answer the room stays stopped through a reconnection', async () => {
    await inCall();
    await click('block');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    await click('retryDismiss');
    const joins = count('join');
    await says({ type: 'ready', refs: true });
    expect(count('join')).toBe(joins);
  });

  it('a group press leaves the group for good: a later call that ends starts a search', async () => {
    await startRoom();
    await says({ type: 'ready', refs: true });
    await says({ type: 'group', groupId: 'g', self: 's', members: [] });
    group.props!.onPress({ kind: 'block', memberId: M1 });
    await act(async () => undefined);
    await says({ type: 'blocked', ref: M1 });
    await ring();
    await click('accept');
    await says(matched(R2));
    const joins = count('join');
    await says({ type: 'partner-left' });
    expect(count('join')).toBe(joins + 1);
  });

  it('a report opened on one call is not about the call that came after it', async () => {
    await inCall();
    await click('report');
    await says(matched(R2));
    const before = peers.length;
    await submit();
    expect(peers.length).toBe(before);
    expect(peers.at(-1)!.closed).toBe(false);
  });
});

describe('what the room shows when something ends or is being saved', () => {
  const R1 = '11111111-1111-4111-8111-111111111111';
  const CALL = '33333333-3333-4333-8333-333333333333';
  const matched = (ref: string) => ({
    type: 'matched',
    initiator: false,
    partner: {
      nickname: null,
      gender: null,
      country: null,
      language: null,
      interests: [],
      verified: false,
    },
    ref,
  });
  const count = (type: string) =>
    FakeSocket.instances[0]!.sent.filter(
      (line) => (JSON.parse(line) as { type: string }).type === type,
    ).length;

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
      },
    );
  });

  const REASONS = ['declined', 'timeout', 'busy', 'offline', 'cancelled'] as const;
  const NOTICE: Record<(typeof REASONS)[number], string> = {
    declined: 'callDeclined',
    timeout: 'callTimeout',
    busy: 'callBusy',
    offline: 'callOffline',
    cancelled: 'callUnavailable',
  };
  const cases = (['out', 'in'] as const).flatMap((direction) =>
    (['searching', 'stopped'] as const).flatMap((phase) =>
      REASONS.map((reason) => [direction, phase, reason] as const),
    ),
  );

  it.each(cases)('a ring %s while %s ends with %s', async (direction, phase, reason) => {
    await startRoom();
    await says({ type: 'ready', refs: true });
    await says(matched(R1));
    if (phase === 'searching') await says({ type: 'partner-left' });
    else await click('stop');
    if (direction === 'out')
      await says({ type: 'calling', callId: CALL, partner: { nickname: null } });
    else await says({ type: 'incoming', callId: CALL, partner: { nickname: null } });
    const joins = count('join');
    await says({ type: 'call-ended', callId: CALL, reason });
    expect(count('join')).toBe(joins);
    expect(button('accept')).toBeUndefined();
    expect(text()).not.toContain('callingAnonymous');
    if (direction === 'out') {
      // The caller is not left on "Calling...": stopped, with why.
      expect(button('resume')).toBeDefined();
      expect(text()).toContain(NOTICE[reason]);
    } else {
      expect(button('resume') !== undefined).toBe(phase === 'stopped');
      expect(text().includes('callMissed')).toBe(reason !== 'declined');
    }
  });

  it('a ring that ends when nothing was ringing here is not shown', async () => {
    await startRoom();
    await says({ type: 'ready', refs: true });
    await says(matched(R1));
    await says({ type: 'call-ended', callId: CALL, reason: 'cancelled' });
    expect(button('resume')).toBeUndefined();
  });

  it('while a block is being saved the screen says so, not "you stopped"', async () => {
    await startRoom();
    await says({ type: 'ready', refs: true });
    await says(matched(R1));
    await click('block');
    expect(text()).toContain('saving');
    expect(text()).not.toContain('stopped');
    expect(button('resume')).toBeDefined();
    await says({ type: 'blocked', ref: R1 });
    expect(text()).not.toContain('saving');
  });

  it('the notice comes first in the room, above the stage and the fixed bar', async () => {
    await startRoom();
    await says({ type: 'ready', refs: true });
    await says(matched(R1));
    await says({ type: 'error', code: 'block-failed', ref: R1 });
    const room = host.firstElementChild!;
    // One wrapper holds the notice and the retry buttons, in that order.
    const box = room.firstElementChild!;
    expect(box.firstElementChild?.getAttribute('role')).toBe('alert');
    expect(box.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(room.querySelector('button')?.textContent).toBe('retryBlock');
  });
});

describe('ICE recovery: only the initiator restarts', () => {
  type FakePc = {
    connectionState: string;
    signalingState: string;
    onconnectionstatechange: (() => void) | null;
    restarts: number;
    offers: number;
  };
  let pcs: FakePc[];
  const partner = {
    nickname: null,
    gender: null,
    country: null,
    language: null,
    interests: [],
    verified: false,
  };
  const says = async (message: object) =>
    act(async () => FakeSocket.instances[0]!.serverSays(message));
  const sentOffers = () =>
    FakeSocket.instances[0]!.sent.map(
      (line) => JSON.parse(line) as { type: string; data?: { sdp?: { type: string } } },
    ).filter((message) => message.type === 'signal' && message.data?.sdp?.type === 'offer');
  const nextsSent = () =>
    FakeSocket.instances[0]!.sent.filter(
      (line) => (JSON.parse(line) as { type: string }).type === 'next',
    ).length;
  const fail = async (state: string) => {
    const pc = pcs[0]!;
    await act(async () => {
      pc.connectionState = state;
      pc.onconnectionstatechange?.();
    });
  };
  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  beforeEach(() => {
    pcs = [];
    vi.stubGlobal(
      'RTCPeerConnection',
      class {
        connectionState = 'new';
        signalingState = 'stable';
        onconnectionstatechange: (() => void) | null = null;
        restarts = 0;
        offers = 0;
        constructor() {
          pcs.push(this);
        }
        addTrack() {}
        close() {}
        async getStats() {
          return [];
        }
        restartIce() {
          this.restarts += 1;
        }
        async createOffer() {
          this.offers += 1;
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
  });

  const callAs = async (initiator: boolean) => {
    await startRoom();
    await says({ type: 'ready' });
    await says({ type: 'matched', initiator, partner });
  };

  it('the initiator restarts ICE once when the connection fails', async () => {
    await callAs(true);
    const before = sentOffers().length;
    await fail('failed');
    expect(pcs[0]!.restarts).toBe(1);
    expect(sentOffers().length).toBe(before + 1);
  });

  it('the non-initiator neither restarts nor sends an offer: it waits, then moves on', async () => {
    await callAs(false);
    await fail('failed');
    await advance(0);
    expect(pcs[0]!.restarts).toBe(0);
    expect(pcs[0]!.offers).toBe(0);
    expect(sentOffers()).toHaveLength(0);
    // The initiator's restart offer did not reach it: after the same window it looks again.
    const before = nextsSent();
    await advance(8_000);
    expect(nextsSent()).toBe(before + 1);
    expect(text()).toContain('callFailed');
  });

  it('the non-initiator that is only disconnected does not restart either', async () => {
    await callAs(false);
    await fail('disconnected');
    await advance(5_500);
    expect(pcs[0]!.restarts).toBe(0);
    expect(sentOffers()).toHaveLength(0);
  });

  it('a connection that comes back while the non-initiator waits cancels the give-up', async () => {
    await callAs(false);
    await fail('failed');
    await advance(4_000);
    await fail('connected');
    const before = nextsSent();
    await advance(20_000);
    expect(nextsSent()).toBe(before);
  });
});

describe('picking a camera or microphone', () => {
  const busy = () => Object.assign(new Error('busy'), { name: 'NotReadableError' });
  const pick = async (id: string, value: string) => {
    const select = host.querySelector<HTMLSelectElement>(id)!;
    await act(async () => {
      select.value = value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
  };
  const gum = () => navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>;

  beforeEach(() => {
    (navigator.mediaDevices.enumerateDevices as ReturnType<typeof vi.fn>).mockResolvedValue([
      { kind: 'videoinput', deviceId: 'cam1' },
      { kind: 'videoinput', deviceId: 'cam2' },
      { kind: 'audioinput', deviceId: 'mic1' },
      { kind: 'audioinput', deviceId: 'mic2' },
    ]);
  });

  it('a camera that is busy while the old one runs: the old one is stopped and the pick is retried', async () => {
    await startRoom();
    const calls = gum().mock.calls.length;
    const fresh = makeStream();
    gum().mockRejectedValueOnce(busy());
    gum().mockImplementationOnce(async () => fresh.stream);
    const oldCamera = streams[0]!.tracks[0]!;
    await pick('#videochat-live-camera', 'cam2');
    // The old camera is freed BEFORE the second attempt, not just dropped afterwards.
    expect(oldCamera.stop.mock.invocationCallOrder[0]).toBeLessThan(
      gum().mock.invocationCallOrder[calls + 1]!,
    );
    expect(gum().mock.calls.length).toBe(calls + 2);
    expect(gum().mock.calls[calls + 1]![0]).toEqual({
      video: { ...VIDEO_CONSTRAINTS, deviceId: { exact: 'cam2' } },
      audio: false,
    });
    expect(text()).not.toContain('deviceSwitchFailed');
  });

  it('when the pick cannot start, the previous device is reopened and a notice shows', async () => {
    await startRoom();
    const calls = gum().mock.calls.length;
    gum().mockRejectedValueOnce(busy());
    gum().mockRejectedValueOnce(busy());
    await pick('#videochat-live-camera', 'cam2');
    expect(gum().mock.calls.length).toBe(calls + 3);
    expect(text()).toContain('deviceSwitchFailed');
  });

  it('a microphone pick gets the same retry', async () => {
    await startRoom();
    const calls = gum().mock.calls.length;
    gum().mockRejectedValueOnce(busy());
    const oldMic = streams[0]!.tracks[1]!;
    await pick('#videochat-live-mic', 'mic2');
    expect(oldMic.stop.mock.invocationCallOrder[0]).toBeLessThan(
      gum().mock.invocationCallOrder[calls + 1]!,
    );
    expect(gum().mock.calls.length).toBe(calls + 2);
  });

  it('when nothing can start, the camera shows as off and turning it on opens it again', async () => {
    await startRoom();
    const calls = gum().mock.calls.length;
    const old = streams[0]!.tracks[0]!;
    old.stop.mockImplementation(() => {
      old.readyState = 'ended';
    });
    gum().mockRejectedValueOnce(busy());
    gum().mockRejectedValueOnce(busy());
    gum().mockRejectedValueOnce(busy());
    await pick('#videochat-live-camera', 'cam2');
    expect(gum().mock.calls.length).toBe(calls + 3);
    expect(text()).toContain('deviceSwitchFailed');
    const cameraButton = (label: string) =>
      [...host.querySelectorAll('button')].find((item) => item.title === label);
    // A stopped camera is not shown as on.
    expect(cameraButton('cameraOn')).toBeDefined();

    const fresh = makeStream();
    gum().mockImplementationOnce(async () => fresh.stream);
    await act(async () => {
      cameraButton('cameraOn')!.click();
    });
    expect(gum().mock.calls.length).toBe(calls + 4);
    expect(gum().mock.calls[calls + 3]![0]).toMatchObject({ audio: false });
    expect(cameraButton('cameraOff')).toBeDefined();
  });

  it('turning a working camera off and on only toggles it', async () => {
    await startRoom();
    const calls = gum().mock.calls.length;
    const cameraButton = (label: string) =>
      [...host.querySelectorAll('button')].find((item) => item.title === label);
    await act(async () => {
      cameraButton('cameraOff')!.click();
    });
    expect(streams[0]!.tracks[0]!.enabled).toBe(false);
    await act(async () => {
      cameraButton('cameraOn')!.click();
    });
    expect(streams[0]!.tracks[0]!.enabled).toBe(true);
    expect(gum().mock.calls.length).toBe(calls);
  });

  it('a refusal that is not "busy" keeps the running device and says so', async () => {
    await startRoom();
    gum().mockRejectedValueOnce(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
    await pick('#videochat-live-camera', 'cam2');
    expect(streams[0]!.tracks[0]!.stop).not.toHaveBeenCalled();
    expect(text()).toContain('deviceSwitchFailed');
  });
});

describe('a lost socket keeps the call, and a deploy (1012) has its own retry schedule', () => {
  type FakePc = {
    closed: boolean;
    connectionState: string;
    signalingState: string;
    onconnectionstatechange: (() => void) | null;
    restarts: number;
  };
  let pcs: FakePc[];
  const partner = {
    nickname: null,
    gender: null,
    country: null,
    language: null,
    interests: [],
    verified: false,
  };
  const REF = '11111111-1111-4111-8111-111111111111';
  const says = (index: number, message: object) =>
    act(async () => FakeSocket.instances[index]!.serverSays(message));
  const sentOn = (index: number) =>
    FakeSocket.instances[index]!.sent.map(
      (line) => JSON.parse(line) as { type: string; token?: string; data?: { sdp?: object } },
    );
  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  /** The network closes the socket. */
  const drop = (index: number, code = 1006) =>
    act(async () => {
      FakeSocket.instances[index]!.readyState = 3;
      FakeSocket.instances[index]!.onclose?.({ code });
    });
  const inCall = async (initiator = false, resume: string | null = 'tok1') => {
    await startRoom();
    await says(0, { type: 'ready', refs: true });
    await says(0, { type: 'matched', initiator, partner, ref: REF, ...(resume ? { resume } : {}) });
  };
  const likeDisabled = () => (button('like') as HTMLButtonElement | undefined)?.disabled;

  beforeEach(() => {
    pcs = [];
    vi.stubGlobal(
      'RTCPeerConnection',
      class {
        closed = false;
        connectionState = 'new';
        signalingState = 'stable';
        onconnectionstatechange: (() => void) | null = null;
        restarts = 0;
        constructor() {
          pcs.push(this);
        }
        addTrack() {}
        close() {
          this.closed = true;
        }
        async getStats() {
          return [];
        }
        restartIce() {
          this.restarts += 1;
        }
        async createOffer() {
          return { sdp: 'offer' };
        }
        async setLocalDescription() {}
        get localDescription() {
          return { sdp: 'offer' };
        }
      },
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps the peer connection and the screen, says reconnecting, and takes the call back', async () => {
    await inCall();
    expect(likeDisabled()).toBe(false);
    await drop(0);
    expect(pcs).toHaveLength(1);
    expect(pcs[0]!.closed).toBe(false);
    expect(text()).toContain('reconnecting');
    expect(controlsShown()).toBe(true);
    // Chat, like, block and report wait for the call to come back.
    expect(likeDisabled()).toBe(true);
    expect((button('block') as HTMLButtonElement).disabled).toBe(true);
    await advance(1_100);
    expect(FakeSocket.instances).toHaveLength(2);
    await says(1, { type: 'ready', refs: true });
    // The first thing the new socket says is the token; it searches for nobody.
    expect(sentOn(1).map((message) => message.type)).toEqual(['resume']);
    expect(sentOn(1)[0]!.token).toBe('tok1');
    await says(1, { type: 'resumed', ref: REF, resume: 'tok2' });
    expect(pcs).toHaveLength(1);
    expect(pcs[0]!.closed).toBe(false);
    expect(text()).not.toContain('reconnecting');
    expect(likeDisabled()).toBe(false);
  });

  it('a call taken back after an API restart has a new reference, and Block uses it', async () => {
    const NEW_REF = '22222222-2222-4222-8222-222222222222';
    await inCall();
    await drop(0, 1012);
    await advance(8_100);
    await says(1, { type: 'ready', refs: true });
    await says(1, { type: 'resumed', ref: NEW_REF, resume: 'tok2' });
    await click('block');
    const blocks = sentOn(1).filter((message) => message.type === 'block') as Array<{
      ref?: string;
    }>;
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.ref).toBe(NEW_REF);
  });

  it('the next loss uses the token of the last resume', async () => {
    await inCall();
    await drop(0);
    await advance(1_100);
    await says(1, { type: 'ready', refs: true });
    await says(1, { type: 'resumed', ref: REF, resume: 'tok2' });
    await drop(1);
    await advance(1_100);
    await says(2, { type: 'ready', refs: true });
    expect(sentOn(2)[0]).toMatchObject({ type: 'resume', token: 'tok2' });
  });

  it('a token renewed by the server replaces the old one', async () => {
    await inCall();
    await says(0, { type: 'resume-token', token: 'tok-newer' });
    await drop(0);
    await advance(1_100);
    await says(1, { type: 'ready', refs: true });
    expect(sentOn(1)[0]).toMatchObject({ type: 'resume', token: 'tok-newer' });
  });

  it('when the server has nothing to take back the call ends and a search starts', async () => {
    await inCall();
    await drop(0);
    await advance(1_100);
    await says(1, { type: 'ready', refs: true });
    await says(1, { type: 'resume-gone' });
    expect(pcs[0]!.closed).toBe(true);
    expect(text()).toContain('partnerLeft');
    expect(sentOn(1).map((message) => message.type)).toEqual(['resume', 'join']);
  });

  it('says a call is on until the room has closed, not after', async () => {
    const busy = () => document.documentElement.hasAttribute('data-nq-realtime');
    await inCall();
    expect(busy()).toBe(true);
    // The camera is off and the start panel is back: what steps aside for a call may return.
    await says(0, { type: 'suspended' });
    expect(pcs[0]!.closed).toBe(true);
    expect(busy()).toBe(false);
  });

  it.each([4401, 4403, 4429])(
    'a close the server meant (%i) does not keep the call',
    async (code) => {
      await inCall();
      await drop(0, code);
      expect(pcs[0]!.closed).toBe(true);
    },
  );

  it('an older server (no token) behaves as before: the call ends with the socket', async () => {
    await inCall(false, null);
    await drop(0);
    expect(pcs[0]!.closed).toBe(true);
  });

  it('a call ended on this side while the socket was down is ended on the server when it is back', async () => {
    await inCall();
    await drop(0);
    await click('stop');
    expect(pcs[0]!.closed).toBe(true);
    await advance(1_100);
    await says(1, { type: 'ready', refs: true });
    // Not resumed, and told to leave: the server does not keep it for 30 seconds more.
    expect(sentOn(1).map((message) => message.type)).toEqual(['leave']);
  });

  it('media that fails while there is no signaling is not given up on: the initiator restarts ICE after resumed', async () => {
    await inCall(true);
    await drop(0);
    await act(async () => {
      pcs[0]!.connectionState = 'failed';
      pcs[0]!.onconnectionstatechange?.();
    });
    expect(pcs[0]!.restarts).toBe(0);
    expect(pcs[0]!.closed).toBe(false);
    await advance(1_100);
    await says(1, { type: 'ready', refs: true });
    expect(sentOn(1).filter((message) => message.data?.sdp)).toHaveLength(0);
    await says(1, { type: 'resumed', ref: REF, resume: 'tok2' });
    expect(pcs[0]!.restarts).toBe(1);
    expect(sentOn(1).filter((message) => message.data?.sdp)).toHaveLength(1);
  });

  describe('both sockets dropped and the media failed', () => {
    const failMedia = async (state = 'have-local-offer') => {
      await drop(0);
      await act(async () => {
        pcs[0]!.signalingState = state;
        pcs[0]!.connectionState = 'failed';
        pcs[0]!.onconnectionstatechange?.();
      });
      await advance(1_100);
      await says(1, { type: 'ready', refs: true });
    };
    const offers = () => sentOn(1).filter((message) => message.data?.sdp);
    const nexts = () => sentOn(1).filter((message) => message.type === 'next');

    it('resumed with the partner still away offers nothing; partner-back sends exactly one restart offer, also from have-local-offer', async () => {
      await inCall(true);
      await failMedia();
      await says(1, { type: 'resumed', ref: REF, resume: 'tok2', partnerAway: true });
      expect(offers()).toHaveLength(0);
      expect(pcs[0]!.restarts).toBe(0);
      expect(text()).toContain('partnerReconnecting');
      expect(likeDisabled()).toBe(true);
      // The pending restart survives the wait (more than the restart window).
      await advance(20_000);
      expect(offers()).toHaveLength(0);
      expect(text()).not.toContain('callFailed');
      await says(1, { type: 'partner-back' });
      expect(offers()).toHaveLength(1);
      expect(pcs[0]!.restarts).toBe(1);
      expect(text()).not.toContain('partnerReconnecting');
      // Nothing is left pending: another partner-back offers nothing more.
      await says(1, { type: 'partner-back' });
      expect(offers()).toHaveLength(1);
    });

    it('resumed, then partner-reconnecting, then partner-back: the offer comes only at the end', async () => {
      await inCall(true);
      await failMedia();
      await says(1, { type: 'resumed', ref: REF, resume: 'tok2', partnerAway: true });
      await says(1, { type: 'partner-reconnecting' });
      expect(offers()).toHaveLength(0);
      expect(text()).toContain('partnerReconnecting');
      await says(1, { type: 'partner-back' });
      expect(offers()).toHaveLength(1);
    });

    it('resumed with the partner present restarts at once, from have-local-offer too', async () => {
      await inCall(true);
      await failMedia();
      await says(1, { type: 'resumed', ref: REF, resume: 'tok2' });
      expect(offers()).toHaveLength(1);
    });

    it('the non-initiator never offers, and a call nobody restarts ends with callFailed after the window', async () => {
      await inCall(false);
      await failMedia('stable');
      await says(1, { type: 'resumed', ref: REF, resume: 'tok2', partnerAway: true });
      await advance(20_000);
      expect(nexts()).toHaveLength(0);
      await says(1, { type: 'partner-back' });
      expect(offers()).toHaveLength(0);
      expect(pcs[0]!.restarts).toBe(0);
      expect(nexts()).toHaveLength(0);
      // The initiator's window plus the margin of the side that waits.
      await advance(9_900);
      expect(nexts()).toHaveLength(0);
      await advance(200);
      expect(text()).toContain('callFailed');
      expect(nexts()).toHaveLength(1);
      expect(offers()).toHaveLength(0);
    });

    it('resumed with the partner away and a restart pending, then partner-left: no offer, the call ends', async () => {
      await inCall(true);
      await failMedia();
      await says(1, { type: 'resumed', ref: REF, resume: 'tok2', partnerAway: true });
      await says(1, { type: 'partner-left' });
      expect(offers()).toHaveLength(0);
      expect(pcs[0]!.restarts).toBe(0);
      expect(pcs[0]!.closed).toBe(true);
      // Nothing pending is left to fire later.
      await advance(20_000);
      expect(offers()).toHaveLength(0);
    });

    it('the non-initiator whose partner came back first also gets the give-up timer on resumed', async () => {
      await inCall(false);
      await failMedia('have-local-offer');
      // The media timeout fires while our socket is down: the restart stays pending.
      await advance(9_000);
      expect(nexts()).toHaveLength(0);
      await says(1, { type: 'resumed', ref: REF, resume: 'tok2' });
      expect(offers()).toHaveLength(0);
      // The initiator's window plus the margin of the side that waits.
      await advance(9_900);
      expect(nexts()).toHaveLength(0);
      await advance(200);
      expect(nexts()).toHaveLength(1);
    });
  });

  it('the other side does not give the call up while signaling is down', async () => {
    await inCall(false);
    await drop(0);
    await act(async () => {
      pcs[0]!.connectionState = 'failed';
      pcs[0]!.onconnectionstatechange?.();
    });
    await advance(20_000);
    expect(pcs[0]!.closed).toBe(false);
    expect(text()).not.toContain('callFailed');
    const nexts = FakeSocket.instances.flatMap((socket) =>
      socket.sent.filter((line) => (JSON.parse(line) as { type: string }).type === 'next'),
    );
    expect(nexts).toHaveLength(0);
  });

  it('the partner reconnecting is said, chat waits, and it clears when they are back', async () => {
    await inCall();
    await says(0, { type: 'partner-reconnecting' });
    expect(text()).toContain('partnerReconnecting');
    expect(likeDisabled()).toBe(true);
    await says(0, { type: 'partner-back' });
    expect(text()).not.toContain('partnerReconnecting');
    expect(likeDisabled()).toBe(false);
  });

  it('after an API restart the first one back is told reconnecting, then resumed clears the wait', async () => {
    await inCall();
    await says(0, { type: 'partner-reconnecting' });
    expect(likeDisabled()).toBe(true);
    // The server pairs them again and sends only `resumed` (no `partner-back`).
    await says(0, { type: 'resumed', ref: REF, resume: 'tok2' });
    expect(text()).not.toContain('partnerReconnecting');
    expect(likeDisabled()).toBe(false);
  });

  it('Block and Report stay available while the partner is away; Like waits; our own socket down blocks them', async () => {
    await inCall();
    await says(0, { type: 'partner-reconnecting' });
    expect(likeDisabled()).toBe(true);
    expect((button('block') as HTMLButtonElement).disabled).toBe(false);
    expect((button('report') as HTMLButtonElement).disabled).toBe(false);
    await says(0, { type: 'partner-back' });
    await drop(0);
    expect((button('block') as HTMLButtonElement).disabled).toBe(true);
    expect((button('report') as HTMLButtonElement).disabled).toBe(true);
  });

  it('the initiator whose media fails while the partner is away waits, and restarts ICE when they are back', async () => {
    await inCall(true);
    await says(0, { type: 'partner-reconnecting' });
    await act(async () => {
      pcs[0]!.connectionState = 'failed';
      pcs[0]!.onconnectionstatechange?.();
    });
    await advance(20_000);
    expect(pcs[0]!.restarts).toBe(0);
    expect(pcs[0]!.closed).toBe(false);
    expect(text()).not.toContain('callFailed');
    const types = () =>
      FakeSocket.instances.flatMap((socket) =>
        socket.sent.map((line) => (JSON.parse(line) as { type: string }).type),
      );
    expect(types()).not.toContain('next');
    await says(0, { type: 'partner-back' });
    expect(pcs[0]!.restarts).toBe(1);
  });

  it('the non-initiator does not give up while the partner is away, and never restarts ICE when they are back', async () => {
    await inCall(false);
    await says(0, { type: 'partner-reconnecting' });
    await act(async () => {
      pcs[0]!.connectionState = 'failed';
      pcs[0]!.onconnectionstatechange?.();
    });
    await advance(20_000);
    expect(pcs[0]!.closed).toBe(false);
    expect(text()).not.toContain('callFailed');
    const sent = () => FakeSocket.instances.flatMap((socket) => socket.sent);
    expect(sent().some((line) => (JSON.parse(line) as { type: string }).type === 'next')).toBe(
      false,
    );
    await says(0, { type: 'partner-back' });
    expect(pcs[0]!.restarts).toBe(0);
    expect(sent().some((line) => line.includes('"sdp"'))).toBe(false);
  });

  it('the non-initiator whose own socket was down does not restart ICE on resumed', async () => {
    await inCall(false);
    await drop(0);
    await act(async () => {
      pcs[0]!.connectionState = 'failed';
      pcs[0]!.onconnectionstatechange?.();
    });
    // Long enough for the media timeout to fire while the socket is down.
    await advance(20_000);
    await says(1, { type: 'ready', refs: true });
    await says(1, { type: 'resumed', ref: REF, resume: 'tok2' });
    expect(pcs[0]!.restarts).toBe(0);
    expect(sentOn(1).filter((message) => message.data?.sdp)).toHaveLength(0);
  });

  it('after a deploy (1012) the first retry waits 3 to 8 seconds, not the usual second', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    await inCall();
    await drop(0, 1012);
    await advance(2_900);
    expect(FakeSocket.instances).toHaveLength(1);
    await advance(200);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('a lost connection that is not a deploy still retries after a second', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    await inCall();
    await drop(0, 1006);
    await advance(1_100);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('the tries of a deploy are not counted against the lost-connection limit, and last 3 minutes', async () => {
    // Almost no wait (the floor of 0.5 s): far more than the usual 10 tries fit in the minutes.
    vi.spyOn(Math, 'random').mockReturnValue(0.01);
    await inCall();
    ticket.mockResolvedValue({ ok: false, reason: 'error' });
    await drop(0, 1012);
    await advance(100_000);
    expect(ticket.mock.calls.length).toBeGreaterThan(30);
    expect(text()).not.toContain('connectionLost');
    expect(controlsShown()).toBe(true);
    await advance(90_000);
    expect(text()).toContain('connectionLost');
    expect(controlsShown()).toBe(false);
  });
});
