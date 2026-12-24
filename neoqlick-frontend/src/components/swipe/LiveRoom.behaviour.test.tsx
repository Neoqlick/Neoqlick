// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UPRIGHT_SETTLE_MS } from '@/lib/live-layer';
import type { LiveMediaEvents, LiveSource } from '@/lib/live-media';
import { LiveStudio } from './LiveStudio';
import { LiveViewer } from './LiveViewer';

vi.mock('@/components/layout/ErrorReporter', () => ({ reportBrowserError: vi.fn() }));

/** The media rooms the page opened, with what a real one would say about them (`events`). */
const rooms = vi.hoisted(
  () =>
    [] as {
      access: { url: string; token: string };
      source: unknown;
      events: LiveMediaEvents;
      close: ReturnType<typeof vi.fn>;
      replaceVideo: ReturnType<typeof vi.fn>;
      applyOff: ReturnType<typeof vi.fn>;
    }[],
);
vi.mock('@/lib/live-media', () => {
  const open = (
    access: { url: string; token: string },
    source: unknown,
    events: LiveMediaEvents,
  ) => {
    const room = {
      access,
      source,
      events,
      close: vi.fn(),
      replaceVideo: vi.fn(async () => {}),
      applyOff: vi.fn(async () => {}),
    };
    rooms.push(room);
    return room;
  };
  return { broadcastLive: open, watchLive: open };
});

// Return a fresh `t` function reference on every render, mirroring NextIntlClientProvider
// after a Next.js Server Action triggers revalidatePath / RSC refresh.
vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => {
    const freshT = (key: string, values?: Record<string, unknown>) =>
      values && 'count' in values ? `${namespace}.${key}:${values.count}` : `${namespace}.${key}`;
    return freshT;
  },
}));

vi.mock('@/i18n/navigation', () => ({
  Link: ({
    href,
    children,
    prefetch: _prefetch,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
    prefetch?: boolean;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.OPEN;
  sent: Array<Record<string, unknown>> = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;

  constructor(public readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(raw: string): void {
    this.sent.push(JSON.parse(raw) as Record<string, unknown>);
  }

  close(code = 1000): void {
    if (this.closed) return;
    this.closed = true;
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code });
  }

  emitOpen(): void {
    this.onopen?.();
  }

  emitMessage(payload: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
}

class FakeMediaStream {
  private tracks: MediaStreamTrack[] = [];

  constructor(initial: MediaStreamTrack[] = []) {
    this.tracks = [...initial];
  }

  getTracks(): MediaStreamTrack[] {
    return [...this.tracks];
  }

  getVideoTracks(): MediaStreamTrack[] {
    return this.tracks.filter((t) => t.kind === 'video');
  }

  getAudioTracks(): MediaStreamTrack[] {
    return this.tracks.filter((t) => t.kind === 'audio');
  }

  addTrack(track: MediaStreamTrack): void {
    this.tracks.push(track);
  }

  removeTrack(track: MediaStreamTrack): void {
    this.tracks = this.tracks.filter((item) => item !== track);
  }
}

const sampleStream = {
  id: '11111111-1111-4111-8111-111111111111',
  title: 'Night Live',
  audience: 'DECK' as const,
  viewerCount: 0,
  startedAt: '2026-12-03T00:00:00.000Z',
  fromMatch: false,
  mine: false,
  host: { nickname: 'Host_1', verified: true, photoId: null },
};

describe('a Live: its chat, its media and its camera', () => {
  let container: HTMLDivElement;
  let root: Root;
  let unmounted: boolean;
  let playSpy: ReturnType<typeof vi.fn>;
  let videoTrack: MediaStreamTrack & { stop: ReturnType<typeof vi.fn> };
  let audioTrack: MediaStreamTrack & { stop: ReturnType<typeof vi.fn> };
  let gum: ReturnType<typeof vi.fn>;
  let order: string[];

  const track = (kind: string, name: string) => {
    const item = {
      kind,
      enabled: true,
      readyState: 'live' as MediaStreamTrackState,
      stop: vi.fn(() => {
        item.readyState = 'ended';
        order.push(`stop ${name}`);
      }),
    };
    return item as unknown as MediaStreamTrack & { stop: ReturnType<typeof vi.fn> };
  };

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    FakeWebSocket.instances = [];
    rooms.length = 0;
    order = [];
    unmounted = false;
    playSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(HTMLMediaElement.prototype, 'play', {
      configurable: true,
      value: playSpy,
    });
    const srcObjects = new WeakMap<HTMLMediaElement, unknown>();
    Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
      configurable: true,
      get() {
        return srcObjects.get(this as HTMLMediaElement) ?? null;
      },
      set(value: unknown) {
        srcObjects.set(this as HTMLMediaElement, value);
      },
    });
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.stubGlobal('MediaStream', FakeMediaStream);

    videoTrack = track('video', 'camera') as typeof videoTrack;
    audioTrack = track('audio', 'mic') as typeof audioTrack;
    gum = vi.fn(async () => {
      order.push('getUserMedia');
      return new FakeMediaStream([videoTrack, audioTrack]);
    });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: gum },
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    if (!unmounted) {
      await act(async () => {
        root.unmount();
      });
    }
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const unmount = async () => {
    unmounted = true;
    await act(async () => {
      root.unmount();
    });
  };

  const advance = async (ms: number) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  };

  const say = async (ws: FakeWebSocket, payload: Record<string, unknown>) => {
    await act(async () => {
      ws.emitMessage(payload);
    });
  };

  const text = () => container.textContent ?? '';
  /** A button by its text; an icon button by what pressing it does (its title), or its name. */
  const buttonWith = (label: string) =>
    [...container.querySelectorAll('button')].find((item) =>
      (item.textContent || item.title || (item.getAttribute('aria-label') ?? '')).includes(label),
    );

  // --------------------------------------------------------------------------- host

  async function startHost(ticketAction = vi.fn()) {
    const startAction = vi.fn().mockResolvedValue({
      ok: true,
      stream: { ...sampleStream, mine: true },
      ticket: {
        ticket: 'host-ticket-1234567890',
        expiresIn: 30,
        role: 'host',
        livekit: { url: 'wss://rtc.test', token: 'media-token' },
      },
    });
    const endAction = vi.fn().mockResolvedValue({ ok: true });

    await act(async () => {
      root.render(
        <LiveStudio
          locale="es"
          nickname="Host_1"
          blur={false}
          startAction={startAction}
          endAction={endAction}
          ticketAction={ticketAction}
        />,
      );
    });

    const input = container.querySelector<HTMLInputElement>('#live-title')!;
    const form = container.querySelector<HTMLFormElement>('form')!;

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, 'Directo de prueba');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    return FakeWebSocket.instances[0]!;
  }

  const viewerEntry = (viewerId: string) => ({ viewerId, nickname: viewerId, verified: false });

  async function hostWithViewers(ids: string[]) {
    const ws = await startHost();
    await act(async () => {
      ws.emitOpen();
    });
    await say(ws, { type: 'ready', role: 'host', selfId: 'host-1', viewers: ids.map(viewerEntry) });
    return ws;
  }

  it('keeps host WebSocket alive across i18n/RSC re-renders, counts viewers and sends the camera once', async () => {
    const startAction = vi.fn().mockResolvedValue({
      ok: true,
      stream: { ...sampleStream, mine: true },
      ticket: {
        ticket: 'host-ticket-1234567890',
        expiresIn: 30,
        role: 'host',
        livekit: { url: 'wss://rtc.test', token: 'media-token' },
      },
    });
    const endAction = vi.fn().mockResolvedValue({ ok: true });

    await act(async () => {
      root.render(
        <LiveStudio
          locale="es"
          nickname="Host_1"
          blur={false}
          startAction={startAction}
          endAction={endAction}
        />,
      );
    });

    const input = container.querySelector<HTMLInputElement>('#live-title')!;
    const form = container.querySelector<HTMLFormElement>('form')!;

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, 'Directo de prueba');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    // Simulate an RSC re-render (e.g. triggered by revalidatePath inside startLiveAction),
    // which yields a brand-new `t` function reference from useTranslations.
    await act(async () => {
      root.render(
        <LiveStudio
          locale="es"
          nickname="Host_1"
          blur={false}
          existingStream={{ ...sampleStream, mine: true }}
          startAction={startAction}
          endAction={endAction}
        />,
      );
    });

    expect(FakeWebSocket.instances).toHaveLength(1);
    const hostWs = FakeWebSocket.instances[0]!;
    expect(hostWs.closed).toBe(false);

    await act(async () => {
      hostWs.emitOpen();
      hostWs.emitMessage({ type: 'ready', role: 'host', selfId: 'host-1', viewers: [] });
      hostWs.emitMessage({
        type: 'viewer-joined',
        viewerId: 'viewer-1',
        nickname: 'Ana',
        verified: false,
      });
      hostWs.emitMessage({
        type: 'viewers',
        count: 1,
        list: [{ viewerId: 'viewer-1', nickname: 'Ana', verified: false }],
      });
    });

    expect(hostWs.closed).toBe(false);
    expect(container.textContent).toContain('Swipe.live.viewersCount:1');
    // One room and one upload, whatever the number of viewers.
    expect(rooms).toHaveLength(1);
    expect(rooms[0]!.access).toEqual({ url: 'wss://rtc.test', token: 'media-token' });
    expect((rooms[0]!.source as LiveSource).tracks()).toEqual([videoTrack, audioTrack]);
    expect(rooms[0]!.close).not.toHaveBeenCalled();
  });

  it('unmounting stops every track, closes the socket and the broadcast', async () => {
    const ws = await hostWithViewers(['v1', 'v2']);
    await unmount();
    expect(videoTrack.stop).toHaveBeenCalled();
    expect(audioTrack.stop).toHaveBeenCalled();
    expect(ws.closed).toBe(true);
    expect(rooms[0]!.close).toHaveBeenCalled();
  });

  it('opens the camera at 720p portrait and 24 fps', async () => {
    await hostWithViewers([]);
    expect(gum.mock.calls[0]![0]).toMatchObject({
      video: { width: { ideal: 720 }, height: { ideal: 1280 }, frameRate: { ideal: 24 } },
      audio: true,
    });
  });

  it('says it is starting until the video is sent, and that it reconnects when it drops', async () => {
    await hostWithViewers([]);
    expect(text()).toContain('Swipe.live.studio.starting');
    await act(async () => rooms[0]!.events.onState('live'));
    expect(text()).not.toContain('Swipe.live.studio.starting');
    await act(async () => rooms[0]!.events.onState('reconnecting'));
    expect(text()).toContain('Swipe.live.studio.reconnecting');
    await act(async () => rooms[0]!.events.onState('live'));
    expect(text()).not.toContain('Swipe.live.studio.reconnecting');
  });

  it('a lost broadcast comes back in a new room with the camera still on, and the chat untouched', async () => {
    const ticketAction = vi.fn().mockResolvedValue({
      ok: true,
      ticket: { ticket: 'again', livekit: { url: 'wss://rtc.test', token: 'second' } },
    });
    const ws = await startHost(ticketAction);
    await say(ws, { type: 'ready', viewers: [] });
    await act(async () => rooms[0]!.events.onState('live'));
    await act(async () => rooms[0]!.events.onLost('dropped'));
    await advance(1_300);
    expect(rooms).toHaveLength(2);
    expect(rooms[1]!.access.token).toBe('second');
    expect(videoTrack.stop).not.toHaveBeenCalled();
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(ws.closed).toBe(false);
  });

  it('the microphone and camera buttons turn them off in the broadcast, also in the next room', async () => {
    const ticketAction = vi.fn().mockResolvedValue({
      ok: true,
      ticket: { ticket: 'again', livekit: { url: 'wss://rtc.test', token: 'second' } },
    });
    const ws = await startHost(ticketAction);
    await say(ws, { type: 'ready', viewers: [] });
    await act(async () => rooms[0]!.events.onState('live'));
    const off = (n: number) => {
      const { isOff } = rooms[n]!.source as LiveSource;
      return [isOff('video'), isOff('audio')];
    };
    expect(off(0)).toEqual([false, false]);
    await act(async () => buttonWith('Swipe.live.studio.muteMic')!.click());
    expect(rooms[0]!.applyOff).toHaveBeenCalledTimes(1);
    expect(off(0)).toEqual([false, true]);
    await act(async () => buttonWith('Swipe.live.studio.camOff')!.click());
    expect(rooms[0]!.applyOff).toHaveBeenCalledTimes(2);
    await act(async () => rooms[0]!.events.onLost('dropped'));
    await advance(1_300);
    expect(off(1)).toEqual([true, true]);
  });

  it('the camera button turns off both cameras of a flip that is under way', async () => {
    await hostWithViewers([]);
    const next = track('video', 'rear');
    gum.mockResolvedValueOnce(stream(next));
    let taken = () => {};
    rooms[0]!.replaceVideo.mockImplementationOnce(
      () => new Promise<void>((resolve) => (taken = resolve)),
    );
    await act(async () => buttonWith('Swipe.live.studio.flipCam')!.click());
    expect(next.enabled).toBe(true);
    await act(async () => buttonWith('Swipe.live.studio.camOff')!.click());
    expect(next.enabled).toBe(false);
    expect(videoTrack.enabled).toBe(false);
    // LiveKit writes it from a mute that is behind.
    next.enabled = true;
    await act(async () => taken());
    expect(next.enabled).toBe(false);
  });

  it('leaving in the middle of a flip stops both cameras', async () => {
    await hostWithViewers([]);
    const next = track('video', 'rear');
    gum.mockResolvedValueOnce(stream(next));
    // The broadcast is closed under it: LiveKit may never answer.
    rooms[0]!.replaceVideo.mockImplementationOnce(() => new Promise<void>(() => {}));
    await act(async () => buttonWith('Swipe.live.studio.flipCam')!.click());
    expect(next.stop).not.toHaveBeenCalled();
    await unmount();
    expect(next.stop).toHaveBeenCalled();
    expect(videoTrack.stop).toHaveBeenCalled();
  });

  it('a room opened again in the middle of a flip sends the new camera', async () => {
    const ticketAction = vi.fn().mockResolvedValue({
      ok: true,
      ticket: { ticket: 'again', livekit: { url: 'wss://rtc.test', token: 'second' } },
    });
    const ws = await startHost(ticketAction);
    await say(ws, { type: 'ready', viewers: [] });
    await act(async () => rooms[0]!.events.onState('live'));
    const next = track('video', 'rear');
    gum.mockResolvedValueOnce(stream(next));
    rooms[0]!.replaceVideo.mockImplementationOnce(() => new Promise<void>(() => {}));
    await act(async () => buttonWith('Swipe.live.studio.flipCam')!.click());
    await act(async () => rooms[0]!.events.onLost('dropped'));
    await advance(1_300);
    const sent = (rooms[1]!.source as LiveSource).tracks();
    expect(sent).toContain(next);
    expect(sent).not.toContain(videoTrack);
  });

  it('the same person live in another tab ends this one and frees its camera', async () => {
    const ws = await hostWithViewers([]);
    await act(async () => rooms[0]!.events.onLost('replaced'));
    expect(text()).toContain('Swipe.live.studio.endedTitle');
    expect(videoTrack.stop).toHaveBeenCalled();
    expect(ws.closed).toBe(true);
  });

  // flip camera

  const flipButton = () => buttonWith('Swipe.live.studio.flipCam')!;
  const busy = () => Object.assign(new Error('busy'), { name: 'NotReadableError' });
  const stream = (...tracks: MediaStreamTrack[]) => new FakeMediaStream(tracks);

  it('flipping on a one-camera-at-a-time phone stops the old camera, retries, and swaps the track', async () => {
    await hostWithViewers(['v1']);
    const next = track('video', 'rear');
    gum.mockImplementationOnce(async () => {
      order.push('getUserMedia (busy)');
      throw busy();
    });
    gum.mockImplementationOnce(async () => {
      order.push('getUserMedia (rear)');
      return stream(next);
    });
    await act(async () => {
      flipButton().click();
    });
    const from = order.indexOf('getUserMedia (busy)');
    expect(order.slice(from, from + 3)).toEqual([
      'getUserMedia (busy)',
      'stop camera',
      'getUserMedia (rear)',
    ]);
    expect(rooms[0]!.replaceVideo).toHaveBeenCalledExactlyOnceWith(next);
    expect(text()).not.toContain('Swipe.live.errors.flipFailed');
  });

  it('a camera opened again upright reaches the viewers already there', async () => {
    await hostWithViewers(['v1']);
    const upright = track('video', 'upright');
    gum.mockImplementationOnce(async () => stream(upright));
    vi.stubGlobal('innerWidth', 393);
    vi.stubGlobal('innerHeight', 852);
    const video = container.querySelector('video')!;
    Object.defineProperty(video, 'videoWidth', { configurable: true, value: 640 });
    Object.defineProperty(video, 'videoHeight', { configurable: true, value: 360 });
    await act(async () => {
      video.dispatchEvent(new Event('resize'));
    });
    await advance(UPRIGHT_SETTLE_MS);
    expect(rooms[0]!.replaceVideo).toHaveBeenCalledExactlyOnceWith(upright);
    expect(videoTrack.stop).toHaveBeenCalled();
    expect(audioTrack.stop).not.toHaveBeenCalled();
  });

  it('turning a computer’s only webcam leaves the mirror on', async () => {
    await hostWithViewers([]);
    const same = Object.assign(track('video', 'same'), {
      getSettings: () => ({ deviceId: 'webcam' }),
    });
    Object.assign(videoTrack, { getSettings: () => ({ deviceId: 'webcam' }) });
    gum.mockImplementationOnce(async () => stream(same));
    await act(async () => {
      flipButton().click();
    });
    expect(container.querySelector('video')!.className).toContain('mirrored');
  });

  it('when the other camera cannot start at all, the previous camera is restored and a notice shows', async () => {
    await hostWithViewers(['v1']);
    const restored = track('video', 'front again');
    gum.mockRejectedValueOnce(busy());
    gum.mockRejectedValueOnce(busy());
    gum.mockResolvedValueOnce(stream(restored));
    await act(async () => {
      flipButton().click();
    });
    expect(videoTrack.stop).toHaveBeenCalled();
    expect(rooms[0]!.replaceVideo).toHaveBeenCalledExactlyOnceWith(restored);
    expect(text()).toContain('Swipe.live.errors.flipFailed');
  });

  it('a refusal that is not "busy" keeps the running camera and says so', async () => {
    await hostWithViewers(['v1']);
    gum.mockRejectedValueOnce(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
    await act(async () => {
      flipButton().click();
    });
    expect(videoTrack.stop).not.toHaveBeenCalled();
    expect(text()).toContain('Swipe.live.errors.flipFailed');
  });

  it('when even the restore fails the camera shows as off, and turning it on opens it again', async () => {
    await hostWithViewers(['v1']);
    gum.mockRejectedValueOnce(busy());
    gum.mockRejectedValueOnce(busy());
    gum.mockRejectedValueOnce(busy());
    await act(async () => {
      flipButton().click();
    });
    expect(text()).toContain('Swipe.live.errors.flipFailed');
    expect(videoTrack.stop).toHaveBeenCalled();
    // A dead camera is not shown as on: the button offers to turn it on.
    expect(buttonWith('Swipe.live.studio.camOn')).toBeDefined();

    const reopened = track('video', 'reopened');
    gum.mockResolvedValueOnce(stream(reopened));
    await act(async () => {
      buttonWith('Swipe.live.studio.camOn')!.click();
    });
    expect(rooms[0]!.replaceVideo).toHaveBeenCalledExactlyOnceWith(reopened);
    expect(reopened.enabled).toBe(true);
    expect(buttonWith('Swipe.live.studio.camOff')).toBeDefined();
  });

  it('a camera the host turned off and the system then took stays off after a flip', async () => {
    await hostWithViewers(['v1']);
    await act(async () => buttonWith('Swipe.live.studio.camOff')!.click());
    Object.assign(videoTrack, { readyState: 'ended' });
    const next = track('video', 'rear');
    gum.mockResolvedValueOnce(stream(next));
    await act(async () => flipButton().click());
    expect((rooms[0]!.source as LiveSource).isOff('video')).toBe(true);
    expect(next.enabled).toBe(false);
    expect(buttonWith('Swipe.live.studio.camOn')).toBeDefined();
  });

  it('a camera the host turned off stays off after a flip that failed and one that works', async () => {
    await hostWithViewers(['v1']);
    await act(async () => buttonWith('Swipe.live.studio.camOff')!.click());
    for (let i = 0; i < 3; i += 1) gum.mockRejectedValueOnce(busy());
    await act(async () => flipButton().click());
    const next = track('video', 'rear');
    gum.mockResolvedValueOnce(stream(next));
    Object.assign(videoTrack, { readyState: 'ended' });
    await act(async () => flipButton().click());
    expect((rooms[0]!.source as LiveSource).isOff('video')).toBe(true);
    expect(next.enabled).toBe(false);
  });

  it('a camera that was lost while on is on after a flip', async () => {
    await hostWithViewers(['v1']);
    for (let i = 0; i < 3; i += 1) gum.mockRejectedValueOnce(busy());
    await act(async () => flipButton().click());
    Object.assign(videoTrack, { readyState: 'ended' });
    const next = track('video', 'rear');
    gum.mockResolvedValueOnce(stream(next));
    await act(async () => flipButton().click());
    expect((rooms[0]!.source as LiveSource).isOff('video')).toBe(false);
    expect(next.enabled).toBe(true);
  });

  it('turning a working camera off and on again only toggles it, without opening a new one', async () => {
    await hostWithViewers(['v1']);
    const calls = gum.mock.calls.length;
    await act(async () => {
      buttonWith('Swipe.live.studio.camOff')!.click();
    });
    expect(videoTrack.enabled).toBe(false);
    await act(async () => {
      buttonWith('Swipe.live.studio.camOn')!.click();
    });
    expect(videoTrack.enabled).toBe(true);
    expect(gum.mock.calls.length).toBe(calls);
  });

  // ------------------------------------------------------------------------ viewer

  async function startViewer(
    ticketAction = vi.fn().mockResolvedValue({
      ok: true,
      ticket: {
        ticket: 'viewer-ticket-1234567890',
        expiresIn: 30,
        role: 'viewer',
        livekit: { url: 'wss://rtc.test', token: 'media-token' },
      },
    }),
    reportAction = vi.fn().mockResolvedValue({ ok: true }),
  ) {
    await act(async () => {
      root.render(
        <LiveViewer
          locale="es"
          stream={sampleStream}
          blur={false}
          ticketAction={ticketAction}
          reportAction={reportAction}
        />,
      );
    });
    return { ticketAction, reportAction, ws: FakeWebSocket.instances.at(-1)! };
  }

  it('keeps viewer WebSocket alive across re-renders, and gives its video element to the media room', async () => {
    const ticketAction = vi.fn().mockResolvedValue({
      ok: true,
      ticket: {
        ticket: 'viewer-ticket-1234567890',
        expiresIn: 30,
        role: 'viewer',
        livekit: { url: 'wss://rtc.test', token: 'media-token' },
      },
    });
    const reportAction = vi.fn().mockResolvedValue({ ok: true });

    await act(async () => {
      root.render(
        <LiveViewer
          locale="es"
          stream={sampleStream}
          blur={false}
          ticketAction={ticketAction}
          reportAction={reportAction}
        />,
      );
    });

    // Re-render with fresh function props & fresh `t` reference.
    await act(async () => {
      root.render(
        <LiveViewer
          locale="es"
          stream={sampleStream}
          blur={false}
          ticketAction={vi.fn()}
          reportAction={vi.fn()}
        />,
      );
    });

    expect(FakeWebSocket.instances).toHaveLength(1);
    const viewerWs = FakeWebSocket.instances[0]!;
    expect(viewerWs.closed).toBe(false);

    await act(async () => {
      viewerWs.emitOpen();
      viewerWs.emitMessage({
        type: 'ready',
        role: 'viewer',
        selfId: 'v-1',
        viewerCount: 1,
        hostOnline: true,
      });
    });
    expect(text()).toContain('Swipe.live.viewer.connecting');
    await act(async () => rooms[0]!.events.onState('live'));

    expect(rooms).toHaveLength(1);
    expect((rooms[0]!.source as () => unknown)()).toBe(container.querySelector('video'));
    expect(container.textContent).toContain('Swipe.live.viewersCount:1');
    expect(container.textContent).not.toContain('Swipe.live.viewer.connecting');
  });

  it('says it waits for the host while the room has none', async () => {
    await startViewer();
    await act(async () => rooms[0]!.events.onState('waiting'));
    expect(text()).toContain('Swipe.live.viewer.waitingHost');
    await act(async () => rooms[0]!.events.onState('live'));
    expect(text()).not.toContain('Swipe.live.viewer.waitingHost');
  });

  it('keeps the sound off until the viewer turns it on', async () => {
    await startViewer();
    const video = container.querySelector<HTMLVideoElement>('video')!;
    expect(video.muted).toBe(true);
    await act(async () => buttonWith('Swipe.live.viewer.unmute')!.click());
    expect(video.muted).toBe(false);
    expect(playSpy).toHaveBeenCalled();
  });

  it('unmounting the viewer closes the media and the socket', async () => {
    const { ws } = await startViewer();
    await unmount();
    expect(ws.closed).toBe(true);
    expect(rooms[0]!.close).toHaveBeenCalled();
  });

  it('a busy Live says so and offers a retry that asks for a new ticket', async () => {
    const ticketAction = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, reason: 'busy' })
      .mockResolvedValue({
        ok: true,
        ticket: {
          ticket: 'viewer-ticket-1234567890',
          expiresIn: 30,
          role: 'viewer',
          livekit: { url: 'wss://rtc.test', token: 'media-token' },
        },
      });
    await startViewer(ticketAction);
    await act(async () => {});
    expect(text()).toContain('Swipe.live.viewer.busy');
    await act(async () => {
      buttonWith('Swipe.live.viewer.retry')!.click();
    });
    expect(ticketAction).toHaveBeenCalledTimes(2);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(text()).not.toContain('Swipe.live.viewer.busy');
  });

  it('a Live that is not available says so', async () => {
    await startViewer(vi.fn().mockResolvedValue({ ok: false, reason: 'unavailable' }));
    await act(async () => {});
    expect(text()).toContain('Swipe.live.viewer.unavailable');
  });

  // A report after the Live ended or the viewer was removed

  async function submitReport(reportAction: ReturnType<typeof vi.fn>) {
    await act(async () => {
      buttonWith('Swipe.live.viewer.report')!.click();
    });
    await act(async () => {
      container.querySelector<HTMLInputElement>('input[type="radio"][value="HARASSMENT"]')!.click();
    });
    await act(async () => {
      container
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    return reportAction;
  }

  it('after being removed, the screen keeps a Report button that sends the report', async () => {
    const { ws, reportAction } = await startViewer();
    await say(ws, { type: 'ready', role: 'viewer', selfId: 'v', viewerCount: 1, hostOnline: true });
    await say(ws, { type: 'kicked' });
    expect(text()).toContain('Swipe.live.viewer.kicked');
    await submitReport(reportAction);
    expect(reportAction).toHaveBeenCalledWith(
      'es',
      expect.objectContaining({ liveId: sampleStream.id, reason: 'HARASSMENT' }),
    );
    expect(text()).toContain('Swipe.live.viewer.reported');
  });

  it('after the Live ended the Report button stays for 30 minutes, then goes', async () => {
    const { ws } = await startViewer();
    await say(ws, { type: 'ready', role: 'viewer', selfId: 'v', viewerCount: 1, hostOnline: true });
    await say(ws, { type: 'ended' });
    expect(text()).toContain('Swipe.live.viewer.ended');
    expect(buttonWith('Swipe.live.viewer.report')).toBeDefined();
    await advance(29 * 60 * 1000);
    expect(buttonWith('Swipe.live.viewer.report')).toBeDefined();
    await advance(2 * 60 * 1000);
    expect(buttonWith('Swipe.live.viewer.report')).toBeUndefined();
  });

  it.each(['ended', 'kicked'])('a viewer is in a Live only until it is %s', async (type) => {
    const busy = () => document.documentElement.hasAttribute('data-nq-realtime');
    const { ws } = await startViewer();
    await say(ws, { type: 'ready', role: 'viewer', selfId: 'v', viewerCount: 1, hostOnline: true });
    expect(busy()).toBe(true);
    await say(ws, { type });
    expect(text()).toContain(`Swipe.live.viewer.${type}`);
    expect(busy()).toBe(false);
  });

  it('someone who never got into the room is not offered a report for a Live that is gone', async () => {
    await startViewer(vi.fn().mockResolvedValue({ ok: false, reason: 'gone' }));
    await act(async () => {});
    expect(text()).toContain('Swipe.live.viewer.ended');
    expect(buttonWith('Swipe.live.viewer.report')).toBeUndefined();
  });

  it('shows the API answer when the report is refused, and never "sent"', async () => {
    const reportAction = vi.fn().mockResolvedValue({ ok: false, gone: true });
    const { ws } = await startViewer(undefined, reportAction);
    await say(ws, { type: 'ready', role: 'viewer', selfId: 'v', viewerCount: 1, hostOnline: true });
    await say(ws, { type: 'kicked' });
    await submitReport(reportAction);
    expect(text()).toContain('Swipe.live.viewer.reportGone');
    expect(text()).not.toContain('Swipe.live.viewer.reported');
  });

  it('labels each reaction button with its own text', async () => {
    await startViewer();
    const labels = [...container.querySelectorAll('button[aria-label]')].map((item) =>
      item.getAttribute('aria-label'),
    );
    for (const kind of ['HEART', 'FIRE', 'CLAP', 'WOW', 'LAUGH']) {
      expect(labels).toContain(`Swipe.live.reactions.${kind}`);
    }
  });
});
