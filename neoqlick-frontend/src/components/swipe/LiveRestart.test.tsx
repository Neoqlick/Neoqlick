// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The media rooms the page opened, with what a real one would say about them (`events`). */
const rooms = vi.hoisted(
  () =>
    [] as {
      access: { url: string; token: string };
      source: () => unknown;
      events: LiveMediaEvents;
      close: ReturnType<typeof vi.fn>;
      replaceVideo: ReturnType<typeof vi.fn>;
      applyOff: ReturnType<typeof vi.fn>;
      sync: ReturnType<typeof vi.fn>;
    }[],
);
vi.mock('@/lib/live-media', () => {
  const open = (
    access: { url: string; token: string },
    source: () => unknown,
    events: LiveMediaEvents,
  ) => {
    const room = {
      access,
      source,
      events,
      close: vi.fn(),
      replaceVideo: vi.fn(async () => {}),
      applyOff: vi.fn(async () => {}),
      sync: vi.fn(),
    };
    rooms.push(room);
    return room;
  };
  return {
    broadcastLive: open,
    watchLive: open,
    soundRefused: (error: { name?: string } | null) => error?.name === 'NotAllowedError',
  };
});
vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}`,
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import type { LiveMediaEvents } from '@/lib/live-media';
import { LIVE_RETRY_WAITS_MS } from '@/lib/swipe-live';
import { LiveStudio } from './LiveStudio';
import { LiveViewer } from './LiveViewer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static instances: FakeSocket[] = [];
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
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
  /** The network (or a deploy) closes the socket. */
  closedBy(code: number) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

const STREAM = {
  id: '11111111-1111-4111-8111-111111111111',
  title: 'Late night',
  audience: 'DECK' as const,
  viewerCount: 1,
  startedAt: '2026-12-02T18:00:00.000Z',
  fromMatch: false,
  mine: false,
  host: { nickname: 'Luna_22', verified: false, photoId: null },
};
const TICKET = { ticket: 'live-ticket', livekit: { url: 'wss://rtc.test', token: 'media-token' } };

let root: Root;
let host: HTMLDivElement;
const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const text = () => host.textContent ?? '';
/** The media plays and the chat is in: what a deploy of the API finds. */
const playing = () =>
  act(async () => {
    rooms[0]!.events.onState('live');
    FakeSocket.instances[0]!.serverSays({ type: 'ready' });
  });

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  });
  FakeSocket.instances = [];
  vi.stubGlobal('WebSocket', FakeSocket);
  rooms.length = 0;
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
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a viewer when the API restarts (1012)', () => {
  const ticketAction = vi.fn();
  async function watch() {
    ticketAction.mockReset();
    ticketAction.mockResolvedValue({ ok: true, ticket: TICKET });
    await act(async () => {
      root.render(
        <LiveViewer
          locale="en"
          stream={STREAM}
          blur={false}
          ticketAction={ticketAction}
          reportAction={vi.fn()}
        />,
      );
    });
    await advance(0);
    await playing();
  }

  it('waits 3 to 8 seconds for the first retry', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    await watch();
    expect(FakeSocket.instances).toHaveLength(1);
    await act(async () => FakeSocket.instances[0]!.closedBy(1012));
    await advance(2_900);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(text()).toContain('viewer.reconnecting');
    await advance(200);
    expect(FakeSocket.instances).toHaveLength(2);
    // The video never stopped: only the chat had to come back.
    expect(rooms).toHaveLength(1);
    expect(rooms[0]!.close).not.toHaveBeenCalled();
  });

  it('a lost connection that is not a deploy retries after about a second', async () => {
    await watch();
    await act(async () => FakeSocket.instances[0]!.closedBy(1006));
    await advance(1_300);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('with the video lost too, keeps trying for 3 minutes and the usual tries, and then ends', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.01);
    await watch();
    await act(async () => FakeSocket.instances[0]!.closedBy(1012));
    await act(async () => rooms[0]!.events.onLost('dropped'));
    // The API is still down: every ticket fails.
    ticketAction.mockResolvedValue({ ok: false, reason: 'error' });
    await advance(100_000);
    expect(ticketAction.mock.calls.length).toBeGreaterThan(LIVE_RETRY_WAITS_MS.length + 6);
    expect(text()).toContain('viewer.reconnecting');
    expect(text()).not.toContain('viewer.ended');
    await advance(80_000 + LIVE_RETRY_WAITS_MS.reduce((sum, wait) => sum + wait, 0) + 30_000);
    expect(text()).not.toContain('viewer.reconnecting');
  });

  it.each([1012, 1006])('while the video works, a chat lost (%i) never ends it', async (code) => {
    await watch();
    await act(async () => FakeSocket.instances[0]!.closedBy(code));
    ticketAction.mockResolvedValue({ ok: false, reason: 'error' });
    await advance(10 * 60_000);
    expect(text()).toContain('viewer.reconnecting');
    expect(text()).not.toContain('viewer.ended');
    expect(rooms[0]!.close).not.toHaveBeenCalled();
    ticketAction.mockResolvedValue({ ok: true, ticket: TICKET });
    await advance(20_000);
    await act(async () => FakeSocket.instances.at(-1)!.serverSays({ type: 'ready' }));
    expect(text()).not.toContain('viewer.reconnecting');
    expect(rooms).toHaveLength(1);
  });

  it('without a deploy the same failures end the Live after about a minute', async () => {
    await watch();
    await act(async () => FakeSocket.instances[0]!.closedBy(1006));
    await act(async () => rooms[0]!.events.onLost('dropped'));
    ticketAction.mockResolvedValue({ ok: false, reason: 'error' });
    await advance(50_000);
    expect(text()).toContain('viewer.reconnecting');
    await advance(10_000);
    // The first ticket, and one for each wait.
    expect(ticketAction).toHaveBeenCalledTimes(1 + LIVE_RETRY_WAITS_MS.length);
    expect(text()).not.toContain('viewer.reconnecting');
  });
});

describe('a host when the API restarts (1012)', () => {
  const startAction = vi.fn();
  const ticketAction = vi.fn();

  beforeEach(() => {
    startAction.mockReset();
    ticketAction.mockReset();
    startAction.mockResolvedValue({ ok: true, stream: { ...STREAM, mine: true }, ticket: TICKET });
    const track = { stop: vi.fn(), kind: 'video', getSettings: () => ({}) };
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async () => ({
          getTracks: () => [track],
          getVideoTracks: () => [track],
          getAudioTracks: () => [],
        })),
        enumerateDevices: vi.fn(async () => []),
      },
    });
  });

  async function goLive() {
    await act(async () => {
      root.render(
        <LiveStudio
          locale="en"
          nickname="Host_1"
          blur={false}
          startAction={startAction}
          endAction={vi.fn()}
          ticketAction={ticketAction}
        />,
      );
    });
    await advance(0);
    const form = host.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await advance(0);
    await playing();
  }

  it('comes back on the restart schedule, not after the usual 1.2 seconds', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    ticketAction.mockResolvedValue({ ok: true, ticket: TICKET });
    await goLive();
    expect(FakeSocket.instances).toHaveLength(1);
    await act(async () => FakeSocket.instances[0]!.closedBy(1012));
    await advance(2_900);
    expect(ticketAction).not.toHaveBeenCalled();
    await advance(200);
    expect(ticketAction).toHaveBeenCalledTimes(1);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('keeps asking for a ticket while the API is down, past the usual tries', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.01);
    ticketAction.mockResolvedValue({ ok: false, reason: 'error' });
    await goLive();
    await act(async () => FakeSocket.instances[0]!.closedBy(1012));
    await act(async () => rooms[0]!.events.onLost('dropped'));
    await advance(100_000);
    expect(ticketAction.mock.calls.length).toBeGreaterThan(LIVE_RETRY_WAITS_MS.length + 6);
    expect(text()).toContain('studio.reconnecting');
    await advance(80_000 + LIVE_RETRY_WAITS_MS.reduce((sum, wait) => sum + wait, 0) + 30_000);
    expect(text()).not.toContain('studio.reconnecting');
  });

  it('stays on air with its chat down for as long as the video goes out', async () => {
    ticketAction.mockResolvedValue({ ok: false, reason: 'error' });
    await goLive();
    await act(async () => FakeSocket.instances[0]!.closedBy(1012));
    await advance(10 * 60_000);
    expect(text()).toContain('studio.reconnecting');
    expect(rooms[0]!.close).not.toHaveBeenCalled();
  });

  it.each(['gone', 'kicked'] as const)(
    'a final refusal (%s) during the backoff ends it at once, no retries for 3 minutes',
    async (reason) => {
      vi.spyOn(Math, 'random').mockReturnValue(0.01);
      ticketAction.mockResolvedValue({ ok: false, reason });
      await goLive();
      await act(async () => FakeSocket.instances[0]!.closedBy(1012));
      await advance(100_000);
      expect(ticketAction).toHaveBeenCalledTimes(1);
      expect(text()).not.toContain('studio.reconnecting');
    },
  );

  it.each(['busy', 'unavailable'] as const)(
    'a media server that is starting again too (%s) does not end a Live that was on air',
    async (reason) => {
      vi.spyOn(Math, 'random').mockReturnValue(0.01);
      ticketAction.mockResolvedValueOnce({ ok: false, reason });
      ticketAction.mockResolvedValue({ ok: true, ticket: TICKET });
      await goLive();
      await act(async () => FakeSocket.instances[0]!.closedBy(1012));
      await advance(10_000);
      expect(ticketAction).toHaveBeenCalledTimes(2);
      expect(FakeSocket.instances).toHaveLength(2);
    },
  );
});
