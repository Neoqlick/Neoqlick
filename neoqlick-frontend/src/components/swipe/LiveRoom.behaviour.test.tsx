// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UPRIGHT_SETTLE_MS } from '@/lib/live-layer';
import { LIVE_QUESTION_SETTLE_MS } from '@/lib/swipe-live';
import {
  LIVE_GO_WAIT_MS,
  LIVE_GUEST_ERROR_MS,
  LIVE_NOT_NOW_MS,
  LIVE_OFF_AIR_MS,
  LIVE_OFF_BUTTON_MS,
} from '@/lib/live-stage';
import type { LiveMediaEvents, LiveSource, LiveWatchView } from '@/lib/live-media';
import { LiveStudio } from './LiveStudio';
import { LiveViewer } from './LiveViewer';

vi.mock('@/components/layout/ErrorReporter', () => ({ reportBrowserError: vi.fn() }));

// Looks need WebGL, which this environment has not: a test that wants them turns them on.
const looksOn = vi.hoisted(() => ({ on: false }));
vi.mock('@/lib/live-looks', async (original) => ({
  ...(await original<object>()),
  looksSupported: () => looksOn.on,
}));

// The share sheet's own tests have the matches; here only that it is the sheet that opens.
vi.mock('@/app/[locale]/swipe/live/actions', () => ({
  shareTargetsAction: async () => ({ ok: true, items: [] }),
  shareLiveAction: async () => ({ ok: true }),
}));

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
      sync: ReturnType<typeof vi.fn>;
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
      stream: { ...sampleStream, mine: true, ...(sharing ? { share: true } : {}) },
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

  /** The API says it can share this Live in a chat (`share: true` on the card). */
  let sharing = false;
  afterEach(() => {
    sharing = false;
  });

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
          stream={sharing ? { ...sampleStream, share: true } : sampleStream}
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
    expect((rooms[0]!.source as LiveWatchView).video(0)).toBe(container.querySelector('video'));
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
    const { ws } = await startViewer(undefined, reportAction as never);
    await say(ws, { type: 'ready', role: 'viewer', selfId: 'v', viewerCount: 1, hostOnline: true });
    await say(ws, { type: 'kicked' });
    await submitReport(reportAction);
    expect(text()).toContain('Swipe.live.viewer.reportGone');
    expect(text()).not.toContain('Swipe.live.viewer.reported');
  });

  it('has one heart button in the place of the five reactions', async () => {
    await startViewer();
    const labels = [...container.querySelectorAll('button[aria-label]')].map((item) =>
      item.getAttribute('aria-label'),
    );
    expect(labels.filter((label) => label?.startsWith('Swipe.live.viewer.heart'))).toHaveLength(1);
    expect(labels.some((label) => label?.startsWith('Swipe.live.reactions.'))).toBe(false);
    expect(container.querySelector('fieldset')).toBeNull();
  });

  // -------------------------------------------------------------------- the room's second delivery

  const V2 = { v: 2, pinned: null, commentsOn: true };
  const ANA = { nickname: 'Ana', verified: false, isHost: false };
  const COMMENT_ID = '22222222-2222-4222-8222-222222222222';
  const frame = () => container.querySelector<HTMLElement>('[data-live-frame]')!;
  const hearts = () => container.querySelector('[data-live-hearts]')!.children.length;
  const click = (element: Element | null | undefined) =>
    act(async () => {
      (element as HTMLElement).click();
    });
  /** A tap or a mouse click: a click event that has a pointer behind it. */
  const tap = (element: Element | null | undefined) =>
    act(async () => {
      element!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    });
  const sentOf = (ws: FakeWebSocket, type: string) => ws.sent.filter((m) => m.type === type);
  const pinLine = () => container.querySelector('[data-live-pin]');
  const commentBox = () =>
    container.querySelector('input[aria-label="Swipe.live.commentPlaceholder"]');

  async function watching(ready: Record<string, unknown> = V2) {
    const { ws } = await startViewer();
    await act(async () => ws.emitOpen());
    await say(ws, {
      type: 'ready',
      role: 'viewer',
      selfId: 'v-1',
      viewerCount: 1,
      hostOnline: true,
      ...ready,
    });
    return ws;
  }

  async function hosting(ready: Record<string, unknown> = V2) {
    const ws = await startHost();
    await act(async () => ws.emitOpen());
    await say(ws, { type: 'ready', role: 'host', selfId: 'host-1', viewers: [], ...ready });
    return ws;
  }

  /** The socket drops and the page gets another one, as after a lost network. */
  async function reconnect(ws: FakeWebSocket, ready: Record<string, unknown>) {
    await act(async () => ws.close(1006));
    // The wait grows with each try: long enough for the third.
    await advance(6_000);
    const again = FakeWebSocket.instances.at(-1)!;
    expect(again).not.toBe(ws);
    await act(async () => again.emitOpen());
    await say(again, { type: 'ready', role: 'viewer', selfId: 'v-1', viewerCount: 1, ...ready });
    return again;
  }

  it('asks for the new protocol and the old messages stay understood', async () => {
    const { ws } = await startViewer();
    await act(async () => ws.emitOpen());
    expect(ws.sent[0]).toEqual({ type: 'auth', ticket: 'viewer-ticket-1234567890', v: 4 });
  });

  describe('hearts', () => {
    it('a tap on the picture and on the heart button are the same heart, counted into one message', async () => {
      const ws = await watching();
      await click(frame());
      await click(frame());
      await click(buttonWith('Swipe.live.viewer.heart'));
      // The sender sees their own at once ...
      expect(hearts()).toBe(3);
      expect(sentOf(ws, 'hearts')).toEqual([]);
      await advance(399);
      expect(sentOf(ws, 'hearts')).toEqual([]);
      await advance(1);
      // ... and the room sends it as one number, with no name.
      expect(sentOf(ws, 'hearts')).toEqual([{ type: 'hearts', n: 3 }]);
      expect(sentOf(ws, 'react')).toEqual([]);
      // Nothing more goes out while nobody taps.
      await advance(5_000);
      expect(sentOf(ws, 'hearts')).toHaveLength(1);
    });

    it('a tap on a control, a comment, a link or a sheet is not a heart', async () => {
      const ws = await watching();
      await say(ws, { type: 'comment', id: COMMENT_ID, from: ANA, text: 'Hola a todos' });
      await click(buttonWith('Swipe.live.viewer.unmute'));
      await click(container.querySelector('a[href]'));
      await click(
        [...container.querySelectorAll('li')].find((li) => li.textContent?.includes('Hola')),
      );
      await click(container.querySelector('input'));
      await click(buttonWith('Swipe.live.viewer.report'));
      await click(container.querySelector('dialog h2'));
      await click(container.querySelector('dialog form'));
      await advance(1_000);
      expect(hearts()).toBe(0);
      expect(sentOf(ws, 'hearts')).toEqual([]);
      expect(sentOf(ws, 'react')).toEqual([]);
    });

    it('draws what the room sends, at most 8 for a message and 24 at a time, and lets them go', async () => {
      const ws = await watching();
      await click(frame());
      await say(ws, { type: 'hearts', n: 2 });
      // Their own was drawn once; the room never sends it back, so it is not drawn twice.
      expect(hearts()).toBe(3);
      await say(ws, { type: 'hearts', n: 400 });
      expect(hearts()).toBe(11);
      for (let i = 0; i < 5; i += 1) await say(ws, { type: 'hearts', n: 20 });
      expect(hearts()).toBe(24);
      // The eighth heart of a message starts a little after the first.
      await advance(1_900 + 7 * 90);
      expect(hearts()).toBe(0);
      await say(ws, { type: 'hearts', n: 0 });
      await say(ws, { type: 'hearts', n: 'many' });
      expect(hearts()).toBe(0);
    });

    it('at most 20 hearts go out in one message, however fast the taps', async () => {
      const ws = await watching();
      for (let i = 0; i < 60; i += 1) await click(frame());
      await advance(400);
      expect(sentOf(ws, 'hearts')).toEqual([{ type: 'hearts', n: 20 }]);
      expect(hearts()).toBe(24);
    });

    it('against an API that does not say v: 2 a heart is one reaction, twice a second, and it is drawn when it comes back', async () => {
      const ws = await watching({ v: undefined });
      await click(frame());
      expect(sentOf(ws, 'react')).toEqual([{ type: 'react', kind: 'HEART' }]);
      // Not drawn by the page: the old API sends every reaction back to its sender too.
      expect(hearts()).toBe(0);
      await click(frame());
      await advance(300);
      await click(buttonWith('Swipe.live.viewer.heart'));
      expect(sentOf(ws, 'react')).toHaveLength(1);
      await advance(200);
      await click(frame());
      expect(sentOf(ws, 'react')).toHaveLength(2);
      expect(sentOf(ws, 'hearts')).toEqual([]);
      // Any reaction that arrives is a heart, whatever its kind.
      await say(ws, { type: 'react', id: 'r1', from: 'Ana', kind: 'FIRE' });
      await say(ws, { type: 'react', id: 'r2', from: '', kind: 'HEART' });
      expect(hearts()).toBe(2);
    });

    it('does not send or draw a heart while the chat is down', async () => {
      const ws = await watching();
      await act(async () => ws.close(1006));
      await click(frame());
      await advance(400);
      expect(hearts()).toBe(0);
      expect(sentOf(ws, 'hearts')).toEqual([]);
    });

    it('the host sends no heart, and sees everybody’s', async () => {
      const ws = await hosting();
      expect(buttonWith('Swipe.live.viewer.heart')).toBeUndefined();
      await click(frame());
      await advance(1_000);
      expect(hearts()).toBe(0);
      expect(sentOf(ws, 'hearts')).toEqual([]);
      await say(ws, { type: 'hearts', n: 5 });
      expect(hearts()).toBe(5);
    });
  });

  describe('"joined" lines', () => {
    it.each([
      ['the viewer', watching],
      ['the host', hosting],
    ])('are among the comments, for %s', async (_who, open) => {
      const ws = await open();
      await say(ws, { type: 'joined', names: ['Ana'], others: 0 });
      await say(ws, { type: 'joined', names: ['Ana', 'Luis', 'Sam'], others: 12 });
      const lines = [...container.querySelectorAll('ul li')].map((li) => li.textContent);
      expect(lines).toContain('Swipe.live.joined');
      expect(lines).toContain('Swipe.live.joinedMore');
    });

    it('are not drawn again by a reconnection, and the comments stay', async () => {
      const ws = await watching();
      await say(ws, { type: 'comment', id: COMMENT_ID, from: ANA, text: 'Hola a todos' });
      await say(ws, { type: 'joined', names: ['Luis'], others: 0 });
      const joins = () =>
        [...container.querySelectorAll('ul li')].filter(
          (li) => li.textContent === 'Swipe.live.joined',
        );
      expect(joins()).toHaveLength(1);
      await reconnect(ws, V2);
      expect(joins()).toHaveLength(1);
      expect(text()).toContain('Hola a todos');
    });

    it('ignore a message that names nobody', async () => {
      const ws = await watching();
      await say(ws, { type: 'joined', names: [], others: 4 });
      await say(ws, { type: 'joined' });
      expect(text()).not.toContain('Swipe.live.joined');
    });

    it('keep the last 100 lines', async () => {
      const ws = await watching();
      for (let i = 0; i < 120; i += 1) {
        await say(ws, { type: 'comment', id: 'c' + i, from: ANA, text: 'línea ' + i });
      }
      expect(text()).not.toContain('línea 19');
      expect(text()).toContain('línea 20');
      expect(text()).toContain('línea 119');
    });
  });

  describe('the pinned comment', () => {
    const PINNED = { id: COMMENT_ID, from: ANA, text: 'Bienvenidos al directo', at: 'now' };

    it('is one line under the title for the viewer, with no button, and goes when it is unpinned', async () => {
      const ws = await watching();
      expect(pinLine()).toBeNull();
      await say(ws, { type: 'pinned', comment: PINNED });
      expect(pinLine()!.textContent).toBe('Ana: Bienvenidos al directo');
      expect(pinLine()!.querySelector('button')).toBeNull();
      await say(ws, { type: 'pinned', comment: { ...PINNED, id: 'other', text: 'Otro' } });
      expect(pinLine()!.textContent).toBe('Ana: Otro');
      await say(ws, { type: 'pinned', comment: null });
      expect(pinLine()).toBeNull();
    });

    it('comes back with ready after a reconnection, or is gone if the room has none', async () => {
      const ws = await watching({ ...V2, pinned: PINNED });
      expect(pinLine()!.textContent).toContain('Bienvenidos');
      const second = await reconnect(ws, { ...V2, pinned: null });
      expect(pinLine()).toBeNull();
      await say(second, { type: 'pinned', comment: PINNED });
      await reconnect(second, { ...V2, pinned: PINNED });
      expect(pinLine()!.textContent).toContain('Bienvenidos');
    });

    it('is not drawn for an API that does not say v: 2', async () => {
      await watching({ v: undefined, pinned: PINNED });
      expect(pinLine()).toBeNull();
    });

    it('is pinned by the host with one tap on a comment and one on its button, and unpinned the same way', async () => {
      const ws = await hosting();
      await say(ws, { type: 'comment', id: COMMENT_ID, from: ANA, text: 'Hola a todos' });
      expect(buttonWith('Swipe.live.pin')).toBeUndefined();
      const line = [...container.querySelectorAll('li')].find((li) =>
        li.textContent?.includes('Hola'),
      )!;
      await click(line.querySelector('button'));
      await click(buttonWith('Swipe.live.pin'));
      expect(sentOf(ws, 'pin')).toEqual([{ type: 'pin', commentId: COMMENT_ID }]);
      // The button went: the focus is on its comment, not lost.
      expect(document.activeElement).toBe(line.querySelector('button'));
      // Nothing changes until the room says so.
      expect(pinLine()).toBeNull();
      await say(ws, { type: 'pinned', comment: PINNED });
      expect(pinLine()!.textContent).toContain('Bienvenidos');
      // The host's button on the line, and on the comment itself, both read Unpin.
      await click(line.querySelector('button'));
      expect(buttonWith('Swipe.live.pin')).toBeUndefined();
      await click(buttonWith('Swipe.live.unpin'));
      expect(sentOf(ws, 'unpin')).toEqual([{ type: 'unpin' }]);
      await click(pinLine()!.querySelector('button'));
      expect(sentOf(ws, 'unpin')).toHaveLength(2);
      expect(document.activeElement).toBe(container.querySelector('[data-live-layer]'));
    });

    it('says so when the comment can no longer be pinned', async () => {
      const ws = await hosting();
      await say(ws, { type: 'error', code: 'COMMENT_GONE' });
      expect(text()).toContain('Swipe.live.errors.commentGone');
    });

    it('clears that warning when the host taps Pin again, and shows it again if the room says so', async () => {
      const ws = await hosting();
      await say(ws, { type: 'comment', id: COMMENT_ID, from: ANA, text: 'Hola a todos' });
      const line = [...container.querySelectorAll('li')].find((li) =>
        li.textContent?.includes('Hola'),
      )!;
      await click(line.querySelector('button'));
      await click(buttonWith('Swipe.live.pin'));
      await say(ws, { type: 'error', code: 'COMMENT_GONE' });
      expect(text()).toContain('Swipe.live.errors.commentGone');
      await click(line.querySelector('button'));
      await click(buttonWith('Swipe.live.pin'));
      expect(sentOf(ws, 'pin')).toHaveLength(2);
      expect(text()).not.toContain('Swipe.live.errors.commentGone');
      await say(ws, { type: 'error', code: 'COMMENT_GONE' });
      expect(text()).toContain('Swipe.live.errors.commentGone');
    });

    it('clears the warnings when the host sends a comment', async () => {
      const ws = await hosting();
      const type = async (value: string) => {
        const input = commentBox() as HTMLInputElement;
        await act(async () => {
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
          setter.call(input, value);
          input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => {
          input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        });
      };
      await say(ws, { type: 'error', code: 'COMMENT_GONE' });
      expect(text()).toContain('Swipe.live.errors.commentGone');
      await type('   ');
      expect(sentOf(ws, 'comment')).toEqual([]);
      expect(text()).toContain('Swipe.live.errors.commentGone');
      await type('hola');
      expect(sentOf(ws, 'comment')).toEqual([{ type: 'comment', text: 'hola' }]);
      expect(text()).not.toContain('Swipe.live.errors.commentGone');
      await say(ws, { type: 'error', code: 'CONTACT_BLOCKED' });
      expect(text()).toContain('Swipe.live.errors.contactBlocked');
      await type('adios');
      expect(text()).not.toContain('Swipe.live.errors.contactBlocked');
    });

    it('is not offered to the host by an API that does not say v: 2', async () => {
      const ws = await hosting({ v: undefined });
      await say(ws, { type: 'comment', id: COMMENT_ID, from: ANA, text: 'Hola a todos' });
      const line = [...container.querySelectorAll('li')].find((li) =>
        li.textContent?.includes('Hola'),
      )!;
      expect(line.querySelector('button')).toBeNull();
    });
  });

  describe('comments off and on', () => {
    it('replace the box with one short line for everybody, and the hearts go on', async () => {
      const ws = await watching();
      expect(commentBox()).not.toBeNull();
      await say(ws, { type: 'comments', on: false });
      expect(commentBox()).toBeNull();
      expect(text()).toContain('Swipe.live.commentsOff');
      expect(buttonWith('Swipe.live.viewer.heart')).toBeDefined();
      await click(frame());
      expect(hearts()).toBe(1);
      await say(ws, { type: 'comments', on: true });
      expect(commentBox()).not.toBeNull();
      expect(text()).not.toContain('Swipe.live.commentsOff');
    });

    it('also for a comment that came too late, and for a page that arrives or comes back while they are off', async () => {
      const ws = await watching();
      await say(ws, { type: 'error', code: 'COMMENTS_OFF' });
      expect(commentBox()).toBeNull();
      // Reconnecting: ready is the truth, in both directions.
      const second = await reconnect(ws, { ...V2, commentsOn: true });
      expect(commentBox()).not.toBeNull();
      await reconnect(second, { ...V2, commentsOn: false });
      expect(commentBox()).toBeNull();
      expect(text()).toContain('Swipe.live.commentsOff');
    });

    it('keep the focus in the room when they go off while someone is writing', async () => {
      const ws = await watching();
      (commentBox() as HTMLInputElement).focus();
      await say(ws, { type: 'comments', on: false });
      expect(document.activeElement).toBe(container.querySelector('[data-live-layer]'));
    });

    it('are not turned off by an API that does not say v: 2', async () => {
      await watching({ v: undefined, commentsOn: false });
      expect(commentBox()).not.toBeNull();
    });

    it('have one toggle for the host, named the same either way, that sends the switch', async () => {
      const ws = await hosting();
      const toggle = () =>
        container.querySelector<HTMLButtonElement>(
          'button[aria-label="Swipe.live.studio.commentsOff"]',
        )!;
      expect(toggle().getAttribute('aria-label')).toBe('Swipe.live.studio.commentsOff');
      expect(toggle().getAttribute('aria-pressed')).toBe('false');
      expect(toggle().title).toBe('Swipe.live.studio.commentsOff');
      await click(toggle());
      expect(sentOf(ws, 'comments')).toEqual([{ type: 'comments', on: false }]);
      expect(toggle().getAttribute('aria-pressed')).toBe('true');
      expect(toggle().title).toBe('Swipe.live.studio.commentsOn');
      expect(commentBox()).toBeNull();
      await click(toggle());
      expect(sentOf(ws, 'comments')).toEqual([
        { type: 'comments', on: false },
        { type: 'comments', on: true },
      ]);
      expect(commentBox()).not.toBeNull();
    });

    it('stay as the room says when the toggle could not be sent', async () => {
      const ws = await hosting();
      await act(async () => ws.close(1006));
      await click(buttonWith('Swipe.live.studio.commentsOff'));
      expect(commentBox()).not.toBeNull();
    });

    it('have no toggle for the host against an API that does not say v: 2', async () => {
      await hosting({ v: undefined });
      expect(buttonWith('Swipe.live.studio.commentsOff')).toBeUndefined();
      expect(buttonWith('Swipe.live.studio.commentsOn')).toBeUndefined();
      expect(commentBox()).not.toBeNull();
    });
  });

  describe('sharing a Live from the room', () => {
    const row = () => [...container.querySelectorAll('[data-live-controls] button')];
    const dialogs = () => [...container.querySelectorAll('dialog')];
    const dialogTitle = () => container.querySelector('dialog h2')?.textContent;
    const inSheet = () =>
      [...container.querySelectorAll('dialog button')].map(
        (item) => item.textContent || item.getAttribute('aria-label'),
      );

    it('keeps the report button exactly as it is against an API that does not say share', async () => {
      await watching();
      expect(buttonWith('Swipe.live.viewer.report')).toBeDefined();
      expect(buttonWith('Swipe.live.share.more')).toBeUndefined();
      await click(buttonWith('Swipe.live.viewer.report'));
      expect(dialogTitle()).toBe('Swipe.live.viewer.report');
      expect(dialogs()).toHaveLength(1);
    });

    it('turns the report button into "More" with the same number of buttons in the row', async () => {
      await watching();
      const before = row().length;
      await unmount();
      unmounted = false;
      root = createRoot(container);
      sharing = true;
      await watching();
      expect(row()).toHaveLength(before);
      expect(buttonWith('Swipe.live.share.more')).toBeDefined();
      expect(buttonWith('Swipe.live.viewer.report')).toBeUndefined();
      expect(buttonWith('Swipe.live.share.more')!.getAttribute('aria-haspopup')).toBe('dialog');
    });

    it('opens one sheet with Share and Report and nothing else but its close button', async () => {
      sharing = true;
      await watching();
      await click(buttonWith('Swipe.live.share.more'));
      expect(dialogs()).toHaveLength(1);
      expect(dialogTitle()).toBe('Swipe.live.share.more');
      expect(inSheet().toSorted()).toEqual([
        'Swipe.live.closeSheet',
        'Swipe.live.share.report',
        'Swipe.live.share.share',
      ]);
    });

    it('goes from "More" to the share sheet, and from it to the report, one sheet at a time', async () => {
      sharing = true;
      const { ws } = await startViewer();
      await act(async () => ws.emitOpen());
      await click(buttonWith('Swipe.live.share.more'));
      await click(buttonWith('Swipe.live.share.share'));
      expect(dialogs()).toHaveLength(1);
      expect(dialogTitle()).toBe('Swipe.live.share.title');
      expect(text()).toContain('empty');
      await click(buttonWith('Swipe.live.closeSheet'));
      expect(dialogs()).toHaveLength(0);

      await click(buttonWith('Swipe.live.share.more'));
      await click(buttonWith('Swipe.live.share.report'));
      expect(dialogs()).toHaveLength(1);
      expect(dialogTitle()).toBe('Swipe.live.viewer.report');
      expect(container.querySelector('dialog form')).not.toBeNull();
    });

    it('closes the sheet with Escape and gives the focus back to the "More" button', async () => {
      sharing = true;
      await watching();
      const more = buttonWith('Swipe.live.share.more')!;
      more.focus();
      await click(more);
      await act(async () => {
        container
          .querySelector('dialog')!
          .dispatchEvent(new Event('cancel', { bubbles: false, cancelable: true }));
      });
      expect(dialogs()).toHaveLength(0);
      expect(document.activeElement).toBe(more);
    });
  });

  describe("sharing a Live from the host's viewers sheet", () => {
    const viewersButton = () => buttonWith('Swipe.live.studio.viewersHeading');
    const dialogTitles = () =>
      [...container.querySelectorAll('dialog h2')].map((h) => h.textContent);

    it('has "Share" in the header of the viewers sheet, beside the close button', async () => {
      sharing = true;
      await hosting();
      const buttons = [...container.querySelectorAll('[data-live-controls] button')].length;
      await click(viewersButton());
      const head = container.querySelector('dialog h2')!.parentElement!;
      expect(
        [...head.querySelectorAll('button')].map(
          (b) => b.textContent || b.getAttribute('aria-label'),
        ),
      ).toEqual(['Swipe.live.share.share', 'Swipe.live.closeSheet']);
      // No button was added to the room for it.
      await click(buttonWith('Swipe.live.closeSheet'));
      expect(container.querySelectorAll('[data-live-controls] button')).toHaveLength(buttons);
    });

    it('has "Looks" beside "Share" when the browser can make them, and no button more in the room', async () => {
      sharing = true;
      looksOn.on = true;
      try {
        await hosting();
        const buttons = [...container.querySelectorAll('[data-live-controls] button')].length;
        await click(viewersButton());
        const head = container.querySelector('dialog h2')!.parentElement!;
        expect(
          [...head.querySelectorAll('button')].map(
            (b) => b.textContent || b.getAttribute('aria-label'),
          ),
        ).toEqual(['Swipe.live.looks.title', 'Swipe.live.share.share', 'Swipe.live.closeSheet']);
        await click(buttonWith('Swipe.live.looks.title'));
        expect(dialogTitles()).toEqual(['Swipe.live.looks.title']);
        expect(container.querySelectorAll('dialog input[type="radio"]')).toHaveLength(7);
        expect(
          container.querySelector<HTMLInputElement>('dialog input[type="radio"]:checked')!.value,
        ).toBe('NONE');
        await click(buttonWith('Swipe.live.closeSheet'));
        expect(container.querySelectorAll('[data-live-controls] button')).toHaveLength(buttons);
      } finally {
        looksOn.on = false;
      }
    });

    it('opens the same share sheet, one sheet at a time, and closes it', async () => {
      sharing = true;
      await hosting();
      await click(viewersButton());
      await click(buttonWith('Swipe.live.share.share'));
      expect(dialogTitles()).toEqual(['Swipe.live.share.title']);
      expect(text()).toContain('empty');
      await click(buttonWith('Swipe.live.closeSheet'));
      expect(container.querySelectorAll('dialog')).toHaveLength(0);
    });

    it('has no "Share" against an API that does not say share', async () => {
      await hosting();
      await click(viewersButton());
      expect(buttonWith('Swipe.live.share.share')).toBeUndefined();
    });
  });

  describe('questions and moderators', () => {
    const V4 = {
      v: 4,
      pinned: null,
      commentsOn: true,
      asking: true,
      shown: null,
      moderator: false,
      guests: { open: false, on: [] },
      guestYou: { state: 'viewer' },
    };
    const ID = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    const typeInto = (input: HTMLInputElement, value: string) =>
      act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        setter.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    const submit = (input: HTMLInputElement) =>
      act(async () => {
        input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
    const controls = () => [...container.querySelectorAll('[data-live-controls] button')];
    const dialog = () => container.querySelector('dialog');
    const askField = () =>
      container.querySelector<HTMLInputElement>('dialog input[aria-label="Swipe.live.ask.title"]')!;
    const askButton = () => buttonWith('Swipe.live.ask.title');
    const cameFrom = (ana = true) => ({
      nickname: ana ? 'Ana' : 'Host',
      verified: false,
      isHost: !ana,
    });

    async function asViewer(
      ready: Record<string, unknown> = V4,
      reportAction: ReturnType<typeof vi.fn> = vi.fn().mockResolvedValue({ ok: true }),
    ) {
      const { ws } = await startViewer(undefined, reportAction as never);
      await act(async () => ws.emitOpen());
      await say(ws, { type: 'ready', role: 'viewer', selfId: 'v-1', viewerCount: 1, ...ready });
      return { ws, reportAction };
    }

    describe('the question button of a viewer', () => {
      it('is there while the host takes questions and comments are on, and names what it does', async () => {
        await asViewer();
        expect(askButton()).toBeDefined();
        expect(askButton()!.getAttribute('aria-haspopup')).toBe('dialog');
      });

      it.each([
        ['an API of protocol 3', { ...V4, v: 3 }],
        ['a host whose page cannot take them', { ...V4, asking: false }],
        ['comments off', { ...V4, commentsOn: false }],
      ])('is not there for %s', async (_name, ready) => {
        await asViewer(ready);
        expect(askButton()).toBeUndefined();
      });

      it('goes and comes back with what the room says', async () => {
        const { ws } = await asViewer();
        await say(ws, { type: 'asking', on: false });
        expect(askButton()).toBeUndefined();
        await say(ws, { type: 'asking', on: true });
        expect(askButton()).toBeDefined();
        await say(ws, { type: 'comments', on: false });
        expect(askButton()).toBeUndefined();
      });

      it('shows nothing of protocol 4 to a page whose API said less, whatever the room sends', async () => {
        const { ws } = await asViewer({ ...V4, v: 3 });
        await say(ws, { type: 'asking', on: true });
        await say(ws, {
          type: 'question-shown',
          question: { id: ID(1), from: cameFrom(), text: 'hola' },
        });
        expect(askButton()).toBeUndefined();
        expect(container.querySelector('[data-live-question]')).toBeNull();
      });

      it('makes a viewer 4 buttons at most, with the stage open and sharing on, and a moderator 5', async () => {
        sharing = true;
        const { ws } = await asViewer({ ...V4, guests: { open: true, on: [] } });
        expect(controls()).toHaveLength(4);
        await say(ws, { type: 'moderator-you', on: true });
        expect(controls()).toHaveLength(5);
        expect(buttonWith('Swipe.live.share.more')).toBeDefined();
      });
    });

    describe('asking', () => {
      it('puts the focus in the one field, and sends the question', async () => {
        const { ws } = await asViewer();
        await click(askButton());
        expect(document.activeElement).toBe(askField());
        expect(container.querySelectorAll('dialog input')).toHaveLength(1);
        await typeInto(askField(), '¿Dónde estás?');
        await submit(askField());
        expect(sentOf(ws, 'question')).toEqual([{ type: 'question', text: '¿Dónde estás?' }]);
      });

      it('says nothing until the answer is due, then "Question sent", empties the field and closes', async () => {
        const { ws } = await asViewer();
        await click(askButton());
        await typeInto(askField(), 'Una pregunta');
        await submit(askField());
        // Waiting: the draft is still there, the field rests, and nothing was claimed.
        expect(askField().readOnly).toBe(true);
        expect(askField().value).toBe('Una pregunta');
        expect(text()).not.toContain('Swipe.live.notes.questionSent');
        await advance(LIVE_QUESTION_SETTLE_MS - 1);
        expect(text()).not.toContain('Swipe.live.notes.questionSent');
        await advance(1);
        expect(dialog()).toBeNull();
        expect(container.querySelector('ul[aria-live] li:last-child')!.textContent).toBe(
          'Swipe.live.notes.questionSent',
        );
        expect(sentOf(ws, 'question')).toHaveLength(1);
        await click(askButton());
        expect(askField().value).toBe('');
        expect(askField().readOnly).toBe(false);
      });

      it('sends once for a double press while it waits', async () => {
        const { ws } = await asViewer();
        await click(askButton());
        await typeInto(askField(), 'Una');
        await submit(askField());
        await submit(askField());
        expect(sentOf(ws, 'question')).toHaveLength(1);
      });

      it('sends nothing for an empty field', async () => {
        const { ws } = await asViewer();
        await click(askButton());
        await typeInto(askField(), '   ');
        expect(askField().form!.querySelector('button')!.disabled).toBe(true);
        await submit(askField());
        expect(sentOf(ws, 'question')).toEqual([]);
      });

      it.each([
        ['COMMENTS_OFF', 'Swipe.live.ask.commentsOff'],
        ['RATE_LIMIT', 'Swipe.live.errors.rateLimit'],
        ['CONTACT_BLOCKED', 'Swipe.live.errors.contactBlocked'],
        ['UNAVAILABLE', 'Swipe.live.ask.unavailable'],
      ])(
        'keeps the draft and says why when the answer is %s, and "sent" is never said',
        async (code, words) => {
          const { ws } = await asViewer();
          await click(askButton());
          await typeInto(askField(), 'Mi pregunta');
          await submit(askField());
          await advance(300);
          await say(ws, { type: 'error', code });
          expect(container.querySelector('dialog [role="alert"]')!.textContent).toBe(words);
          expect(askField().value).toBe('Mi pregunta');
          expect(askField().readOnly).toBe(false);
          await advance(LIVE_QUESTION_SETTLE_MS * 2);
          expect(text()).not.toContain('Swipe.live.notes.questionSent');
          expect(dialog()).not.toBeNull();
          // Typing again clears the old reason, and the draft goes again.
          await typeInto(askField(), 'Mi pregunta otra vez');
          expect(container.querySelector('dialog [role="alert"]')).toBeNull();
          await submit(askField());
          expect(sentOf(ws, 'question')).toHaveLength(2);
        },
      );

      it('keeps the draft when the sheet is closed with the question waiting and it is then refused', async () => {
        const { ws } = await asViewer();
        await click(askButton());
        await typeInto(askField(), 'Mi pregunta');
        await submit(askField());
        await click(buttonWith('Swipe.live.closeSheet'));
        await say(ws, { type: 'error', code: 'RATE_LIMIT' });
        await advance(LIVE_QUESTION_SETTLE_MS * 2);
        expect(text()).not.toContain('Swipe.live.notes.questionSent');
        await click(askButton());
        expect(askField().value).toBe('Mi pregunta');
        expect(container.querySelector('dialog [role="alert"]')!.textContent).toBe(
          'Swipe.live.errors.rateLimit',
        );
      });

      it('gives the draft back with the reason when the refusal comes after "Question sent"', async () => {
        const { ws } = await asViewer();
        await click(askButton());
        await typeInto(askField(), 'Mi pregunta');
        await submit(askField());
        await advance(LIVE_QUESTION_SETTLE_MS);
        expect(text()).toContain('Swipe.live.notes.questionSent');
        await say(ws, { type: 'error', code: 'UNAVAILABLE' });
        expect(container.querySelector('[role="alert"]')!.textContent).toBe(
          'Swipe.live.ask.unavailable',
        );
        await click(askButton());
        expect(askField().value).toBe('Mi pregunta');
      });

      it('does not take the error of a comment for the question’s', async () => {
        const { ws } = await asViewer();
        await click(askButton());
        await typeInto(askField(), 'Mi pregunta');
        await submit(askField());
        await advance(LIVE_QUESTION_SETTLE_MS);
        const box = commentBox() as HTMLInputElement;
        await typeInto(box, 'Un comentario');
        await submit(box);
        await say(ws, { type: 'error', code: 'RATE_LIMIT' });
        expect(text()).toContain('Swipe.live.errors.rateLimit');
        await click(askButton());
        expect(askField().value).toBe('');
      });

      it('does not put a draft over a question the person has begun', async () => {
        const { ws } = await asViewer();
        await click(askButton());
        await typeInto(askField(), 'La primera');
        await submit(askField());
        await advance(LIVE_QUESTION_SETTLE_MS);
        await click(askButton());
        await typeInto(askField(), 'La segunda');
        await say(ws, { type: 'error', code: 'COMMENTS_OFF' });
        expect(askField().value).toBe('La segunda');
      });

      it('says it is not sent when the chat is not there, and keeps the draft', async () => {
        const { ws } = await asViewer();
        await click(askButton());
        await typeInto(askField(), 'Mi pregunta');
        ws.readyState = FakeWebSocket.CLOSED;
        await submit(askField());
        expect(askField().value).toBe('Mi pregunta');
        expect(askField().readOnly).toBe(false);
        expect(text()).not.toContain('Swipe.live.notes.questionSent');
      });
    });

    describe('the question on screen', () => {
      const shown = (words = 'Una pregunta muy larga de verdad') => ({
        id: ID(1),
        from: { nickname: 'Ana', verified: true },
        text: words,
        at: '2026-12-24T10:00:00.000Z',
      });
      const line = () => container.querySelector('[data-live-question]');

      it('takes the pin’s line, with the nickname and the text, and the pin comes back after it', async () => {
        const { ws } = await asViewer();
        await say(ws, { type: 'pinned', comment: { id: ID(2), from: cameFrom(), text: 'Fijado' } });
        expect(pinLine()).not.toBeNull();
        await say(ws, { type: 'question-shown', question: shown() });
        expect(line()!.textContent).toContain('Ana');
        expect(line()!.textContent).toContain('Una pregunta muy larga de verdad');
        expect(pinLine()).toBeNull();
        await say(ws, { type: 'question-shown', question: null });
        expect(line()).toBeNull();
        expect(pinLine()!.textContent).toContain('Fijado');
      });

      it('is read out by a quiet live region, and its drawn line is not read twice', async () => {
        const { ws } = await asViewer();
        await say(ws, { type: 'question-shown', question: shown() });
        const region = container.querySelector('p[aria-live="polite"]')!;
        expect(region.textContent).toBe('Swipe.live.questionShown');
        expect(line()!.querySelector('p')!.getAttribute('aria-hidden')).toBe('true');
      });

      it('comes back with `ready`, and a new `ready` without it clears it', async () => {
        const { ws } = await asViewer({ ...V4, shown: shown() });
        expect(line()).not.toBeNull();
        await reconnect(ws, V4);
        expect(line()).toBeNull();
      });

      it('has no button for a viewer: only the host’s cross ends it', async () => {
        const { ws } = await asViewer();
        await say(ws, { type: 'question-shown', question: shown() });
        expect(line()!.querySelector('button')).toBeNull();
      });

      it('is two lines at most, cut with an ellipsis, and the pin’s stays one', () => {
        const css = readFileSync(join(__dirname, 'LiveRoom.module.css'), 'utf8');
        const block = (name: string) => new RegExp(`\\.${name} \\{[^}]*\\}`).exec(css)?.[0] ?? '';
        expect(block('questionText')).toContain('-webkit-line-clamp: 2');
        expect(block('questionText')).toContain('text-overflow: ellipsis');
        expect(block('pinText')).toContain('white-space: nowrap');
        // The clamp is on a box with no padding, or the top of a third line shows under the two.
        expect(block('questionText')).not.toMatch(/padding/);
      });

      it('has the tick in the comments’ colour, and its own room above the strip with guests', () => {
        const css = readFileSync(join(__dirname, 'LiveRoom.module.css'), 'utf8');
        const block = (name: string) => new RegExp(`\\.${name} \\{[^}]*\\}`).exec(css)?.[0] ?? '';
        expect(block('info')).toContain('--link: var(--color-brand-light)');
        expect(css).toContain("[data-stage='many']:has([data-live-question])");
        expect(css).toContain('margin-block-start: var(--info-h)');
        // An open comment takes the strip: its buttons have to fit.
        expect(css).toContain(
          "[data-stage='many']:has(.comments [aria-expanded='true']) .pin {\n    display: none;",
        );
        // A short screen takes the keyboard's row for the controls, whatever the page detects.
        expect(css).toMatch(
          /@media \(max-width: 34\.999rem\) and \(max-height: 34rem\)[^{]*\{\s*\.controls \{\s*grid-area: 3 \/ 1 \/ 4 \/ -1;/,
        );
      });
    });

    describe('a question that waits for a refusal', () => {
      async function waiting() {
        const { ws } = await asViewer();
        await click(askButton());
        await typeInto(askField(), 'Mi pregunta');
        await submit(askField());
        return ws;
      }

      it('is not said to be sent when the chat drops meanwhile, and the draft stays', async () => {
        const ws = await waiting();
        await act(async () => ws.close(1006));
        await advance(LIVE_QUESTION_SETTLE_MS * 2);
        expect(text()).not.toContain('Swipe.live.notes.questionSent');
        expect(askField().value).toBe('Mi pregunta');
        expect(askField().readOnly).toBe(false);
        expect(container.querySelector('dialog [role="alert"]')!.textContent).toBe(
          'Swipe.live.errors.generic',
        );
      });

      it('is not said to be sent when a new room answers meanwhile, and the draft stays', async () => {
        const ws = await waiting();
        await say(ws, { type: 'ready', role: 'viewer', selfId: 'v-1', viewerCount: 1, ...V4 });
        await advance(LIVE_QUESTION_SETTLE_MS * 2);
        expect(text()).not.toContain('Swipe.live.notes.questionSent');
        expect(askField().value).toBe('Mi pregunta');
        expect(askField().readOnly).toBe(false);
      });

      it('is refused where the room’s errors go when its sheet was closed', async () => {
        const ws = await waiting();
        await click(buttonWith('Swipe.live.closeSheet'));
        expect(text()).not.toContain('Swipe.live.errors.rateLimit');
        await say(ws, { type: 'error', code: 'RATE_LIMIT' });
        expect(container.querySelector('dialog')).toBeNull();
        expect(text()).toContain('Swipe.live.errors.rateLimit');
      });
    });

    describe('a moderator', () => {
      const MODERATOR = {
        ...V4,
        moderator: true,
        viewerCount: 3,
        viewers: [
          { viewerId: 'p-1', nickname: 'Ana', verified: true, moderator: false, onCamera: false },
          { viewerId: 'p-2', nickname: 'Luis', verified: false, moderator: true, onCamera: false },
          { viewerId: 'p-3', nickname: 'Eva', verified: false, moderator: false, onCamera: true },
        ],
      };
      const viewersButton = () => buttonWith('Swipe.live.studio.viewersHeading');
      const lastLine = () => container.querySelector('ul[aria-live] li:last-child')!.textContent;

      it('does not take the error of a removal for the question’s', async () => {
        const { ws } = await asViewer(MODERATOR);
        await click(askButton());
        await typeInto(askField(), 'Mi pregunta');
        await submit(askField());
        await advance(LIVE_QUESTION_SETTLE_MS);
        await click(viewersButton());
        await click(container.querySelector('dialog li button'));
        expect(sentOf(ws, 'kick')).toHaveLength(1);
        await say(ws, { type: 'error', code: 'UNAVAILABLE' });
        // The moderator is told it did not happen; the question is not given back.
        expect(text()).toContain('Swipe.live.guest.refused');
        await click(buttonWith('Swipe.live.closeSheet'));
        await click(askButton());
        expect(askField().value).toBe('');
        expect(container.querySelector('dialog [role="alert"]')).toBeNull();
      });

      it('puts the comments switch back when the API refuses it', async () => {
        const { ws } = await asViewer(MODERATOR);
        await click(viewersButton());
        await click(buttonWith('Swipe.live.studio.commentsOff'));
        expect(sentOf(ws, 'comments')).toEqual([{ type: 'comments', on: false }]);
        expect(buttonWith('Swipe.live.studio.commentsOn')).toBeDefined();
        await say(ws, { type: 'error', code: 'UNAVAILABLE' });
        expect(buttonWith('Swipe.live.studio.commentsOff')).toBeDefined();
        expect(buttonWith('Swipe.live.studio.commentsOn')).toBeUndefined();
        expect(text()).toContain('Swipe.live.guest.refused');
      });

      it('keeps what the room had when the switch is pressed twice and refused twice', async () => {
        const { ws } = await asViewer(MODERATOR);
        await click(viewersButton());
        await click(buttonWith('Swipe.live.studio.commentsOff'));
        await click(buttonWith('Swipe.live.studio.commentsOn'));
        await say(ws, { type: 'error', code: 'UNAVAILABLE' });
        await say(ws, { type: 'error', code: 'UNAVAILABLE' });
        expect(buttonWith('Swipe.live.studio.commentsOff')).toBeDefined();
      });

      it('puts the switch back when the role goes before the API answers it', async () => {
        const { ws } = await asViewer(MODERATOR);
        await click(viewersButton());
        await click(buttonWith('Swipe.live.studio.commentsOff'));
        await say(ws, { type: 'moderator-you', on: false });
        await say(ws, { type: 'moderator-you', on: true });
        await click(viewersButton());
        expect(buttonWith('Swipe.live.studio.commentsOff')).toBeDefined();
      });

      it('says a comment that is gone in its own words, not "gone from here"', async () => {
        const { ws } = await asViewer(MODERATOR);
        await say(ws, { type: 'error', code: 'COMMENT_GONE' });
        expect(text()).toContain('Swipe.live.moderator.commentGone');
        expect(text()).not.toContain('Swipe.live.moderator.gone');
        await say(ws, { type: 'error', code: 'VIEWER_GONE' });
        expect(text()).toContain('Swipe.live.moderator.gone');
      });

      it('does not open the viewers sheet by itself when named again', async () => {
        const { ws } = await asViewer(MODERATOR);
        await click(viewersButton());
        await say(ws, { type: 'moderator-you', on: false });
        await say(ws, { type: 'moderator-you', on: true });
        expect(dialog()).toBeNull();
      });

      it('has the viewers button only with the tools, and a plain viewer never has it', async () => {
        await asViewer();
        expect(viewersButton()).toBeUndefined();
        await unmount();
        unmounted = false;
        root = createRoot(container);
        await asViewer(MODERATOR);
        expect(viewersButton()).toBeDefined();
        expect(viewersButton()!.getAttribute('aria-label')).toBe(
          'Swipe.live.studio.viewersHeading:3',
        );
      });

      it('is told once, quietly, and the tools come and go with the line', async () => {
        const { ws } = await asViewer();
        await say(ws, { type: 'moderator-you', on: true });
        expect(lastLine()).toBe('Swipe.live.notes.moderatorOn');
        expect(viewersButton()).toBeDefined();
        await say(ws, { type: 'moderator-you', on: true });
        expect(text().split('Swipe.live.notes.moderatorOn')).toHaveLength(2);
        await say(ws, { type: 'moderator-you', on: false });
        expect(lastLine()).toBe('Swipe.live.notes.moderatorOff');
        expect(viewersButton()).toBeUndefined();
      });

      it('is not told again for what `ready` restores', async () => {
        await asViewer(MODERATOR);
        expect(text()).not.toContain('Swipe.live.notes.moderatorOn');
      });

      it('keeps a draft, the focus and an open sheet when the tools come and go', async () => {
        const { ws } = await asViewer();
        const box = commentBox() as HTMLInputElement;
        box.focus();
        await typeInto(box, 'Medio escrito');
        await say(ws, { type: 'moderator-you', on: true });
        expect((commentBox() as HTMLInputElement).value).toBe('Medio escrito');
        expect(document.activeElement).toBe(box);
        await click(askButton());
        await typeInto(askField(), 'Mi pregunta');
        await say(ws, { type: 'moderator-you', on: false });
        expect(dialog()).not.toBeNull();
        expect(askField().value).toBe('Mi pregunta');
        await say(ws, { type: 'moderator-you', on: true });
        expect(askField().value).toBe('Mi pregunta');
      });

      it('loses only the viewers sheet when unnamed, and the focus goes to the room', async () => {
        const { ws } = await asViewer(MODERATOR);
        await click(viewersButton());
        expect(dialog()).not.toBeNull();
        await say(ws, { type: 'moderator-you', on: false });
        expect(dialog()).toBeNull();
        expect(document.activeElement).toBe(container.querySelector('[data-live-layer]'));
      });

      it('sees the people the API left, with a count that is the list’s own', async () => {
        await asViewer(MODERATOR);
        await click(viewersButton());
        expect(container.querySelector('dialog h2')!.textContent).toBe(
          'Swipe.live.studio.viewersHeading:3',
        );
        expect(container.querySelectorAll('dialog li')).toHaveLength(3);
      });

      it('shows Remove on plain viewers only, never on a moderator or a person on camera', async () => {
        const { ws } = await asViewer(MODERATOR);
        await click(viewersButton());
        const rows = [...container.querySelectorAll('dialog li')];
        expect(rows.map((row) => row.querySelectorAll('button').length)).toEqual([1, 0, 0]);
        expect(rows[1]!.textContent).toContain('Swipe.live.moderator.label');
        await click(rows[0]!.querySelector('button'));
        expect(sentOf(ws, 'kick')).toEqual([{ type: 'kick', viewerId: 'p-1' }]);
      });

      it('follows the list the API sends, and the count with it', async () => {
        const { ws } = await asViewer(MODERATOR);
        await say(ws, {
          type: 'viewers',
          count: 1,
          list: [{ viewerId: 'p-1', nickname: 'Ana', verified: true, moderator: false }],
        });
        expect(viewersButton()!.getAttribute('aria-label')).toBe(
          'Swipe.live.studio.viewersHeading:1',
        );
        await say(ws, { type: 'moderator', viewerId: 'p-1', on: true });
        await click(viewersButton());
        expect(container.querySelector('dialog li')!.querySelectorAll('button')).toHaveLength(0);
        await say(ws, { type: 'viewer-left', viewerId: 'p-1' });
        expect(container.querySelectorAll('dialog li')).toHaveLength(0);
      });

      it('has the comments switch in the sheet’s header, not as a button over the picture', async () => {
        const { ws } = await asViewer(MODERATOR);
        expect(buttonWith('Swipe.live.studio.commentsOff')).toBeUndefined();
        await click(viewersButton());
        const head = container.querySelector('dialog h2')!.parentElement!;
        const toggle = [...head.querySelectorAll('button')].find((b) =>
          b.textContent?.includes('commentsOff'),
        )!;
        await click(toggle);
        expect(sentOf(ws, 'comments')).toEqual([{ type: 'comments', on: false }]);
        expect(head.textContent).toContain('Swipe.live.studio.commentsOn');
      });

      it('says short words for a refusal and for a person who is gone', async () => {
        const { ws } = await asViewer(MODERATOR);
        await say(ws, { type: 'error', code: 'FORBIDDEN' });
        expect(text()).toContain('Swipe.live.moderator.refused');
        await say(ws, { type: 'error', code: 'VIEWER_GONE' });
        expect(text()).toContain('Swipe.live.moderator.gone');
      });

      describe('a comment', () => {
        const ana = { nickname: 'Ana', verified: false, isHost: false };
        const tapOf = (words: string) =>
          [...container.querySelectorAll<HTMLButtonElement>('ul[aria-live] button')].find((b) =>
            b.textContent?.includes(words),
          );
        const underIt = (label: string) =>
          [...container.querySelectorAll('li[data-chosen] button')].find(
            (b) => b.textContent === label,
          );

        it('is a button named by the comment, with "Report" and "Remove" under it', async () => {
          const { ws } = await asViewer(MODERATOR);
          await say(ws, { type: 'comment', id: ID(3), from: ana, text: 'Hola a todos' });
          expect(tapOf('Hola a todos')!.getAttribute('aria-expanded')).toBe('false');
          await click(tapOf('Hola a todos'));
          expect(
            [...container.querySelectorAll('li[data-chosen] button')].map((b) => b.textContent),
          ).toEqual(['Ana: Hola a todos', 'Swipe.live.share.report', 'Swipe.live.studio.kick']);
        });

        it('is not a button for the host’s own, for an id that is not the room’s, or for a plain viewer', async () => {
          const { ws } = await asViewer(MODERATOR);
          await say(ws, {
            type: 'comment',
            id: ID(3),
            from: cameFrom(false),
            text: 'Del anfitrión',
          });
          await say(ws, { type: 'comment', from: ana, text: 'Sin id' });
          expect(tapOf('Del anfitrión')).toBeUndefined();
          expect(tapOf('Sin id')).toBeUndefined();
          await unmount();
          unmounted = false;
          root = createRoot(container);
          const plain = await asViewer();
          await say(plain.ws, { type: 'comment', id: ID(4), from: ana, text: 'Para nadie' });
          expect(tapOf('Para nadie')).toBeUndefined();
        });

        it('is removed through its author with no block, and nothing asks first', async () => {
          const { ws } = await asViewer(MODERATOR);
          await say(ws, { type: 'comment', id: ID(3), from: ana, text: 'Hola a todos' });
          await click(tapOf('Hola a todos'));
          await click(underIt('Swipe.live.studio.kick'));
          expect(sentOf(ws, 'kick')).toEqual([{ type: 'kick', commentId: ID(3) }]);
          expect(dialog()).toBeNull();
        });

        async function reportIt(reportAction: ReturnType<typeof vi.fn>) {
          const { ws } = await asViewer(MODERATOR, reportAction);
          await say(ws, { type: 'comment', id: ID(3), from: ana, text: 'Hola a todos' });
          await say(ws, { type: 'comment', id: ID(4), from: ana, text: 'Otro más' });
          await click(tapOf('Hola a todos'));
          await click(underIt('Swipe.live.share.report'));
          expect(container.querySelector('dialog h2')!.textContent).toBe(
            'Swipe.live.moderator.reportComment',
          );
          await act(async () => {
            container.querySelector<HTMLInputElement>('dialog input[type="radio"]')!.click();
          });
          await act(async () => {
            container
              .querySelector<HTMLFormElement>('dialog form:not(:has(input[type="checkbox"]))')
              ?.requestSubmit();
          });
        }

        it('is reported with its id from the report sheet, and gone from the reporter’s screen', async () => {
          const reportAction = vi.fn().mockResolvedValue({ ok: true });
          await reportIt(reportAction);
          expect(reportAction).toHaveBeenCalledWith(
            'es',
            expect.objectContaining({ liveId: sampleStream.id, commentId: ID(3) }),
          );
          expect(container.querySelector('dialog output')!.textContent).toBe(
            'Swipe.live.viewer.reported',
          );
          await click(buttonWith('Swipe.live.closeSheet'));
          expect(tapOf('Hola a todos')).toBeUndefined();
          expect(tapOf('Otro más')).toBeDefined();
        });

        it('has words of its own when the API says the comment can no longer be reported', async () => {
          const reportAction = vi.fn().mockResolvedValue({ ok: false, gone: true });
          await reportIt(reportAction);
          expect(container.querySelector('dialog [role="alert"]')!.textContent).toBe(
            'Swipe.live.viewer.reportCommentGone',
          );
          expect(container.querySelector('dialog output')).toBeNull();
          await click(buttonWith('Swipe.live.closeSheet'));
          // Still on screen: nothing was reported.
          expect(tapOf('Hola a todos')).toBeDefined();
        });

        it('sends no commentId for the report of the Live that follows', async () => {
          const reportAction = vi.fn().mockResolvedValue({ ok: true });
          await reportIt(reportAction);
          await click(buttonWith('Swipe.live.closeSheet'));
          sharing = false;
          await click(buttonWith('Swipe.live.viewer.report'));
          expect(container.querySelector('dialog h2')!.textContent).toBe(
            'Swipe.live.viewer.report',
          );
        });
      });
    });

    describe('the host', () => {
      const asked = (n: number, nickname = `Ana${n}`) => ({
        id: ID(n),
        nickname,
        verified: false,
        text: `Pregunta ${nickname}`,
      });
      const HOST = (extra: Record<string, unknown> = {}) => ({
        ...V4,
        questions: { items: [asked(1, 'Ana'), asked(2, 'Luis')], more: 0 },
        viewers: [],
        ...extra,
      });
      const viewersButton = () => buttonWith('Swipe.live.studio.viewersHeading');

      it('shares one dot for requests to join and open questions, and the name says each count', async () => {
        const ws = await hosting(HOST());
        expect(viewersButton()!.hasAttribute('data-dot')).toBe(true);
        expect(viewersButton()!.getAttribute('aria-label')).toBe(
          'Swipe.live.studio.viewersHeading:0, Swipe.live.questions.dotQuestions:2',
        );
        await say(ws, { type: 'guests', open: true, on: [] });
        await say(ws, {
          type: 'guest-asks',
          asks: [{ viewerId: 'p-9', nickname: 'Eva', verified: false }],
          more: 0,
          invited: [],
        });
        expect(viewersButton()!.getAttribute('aria-label')).toBe(
          'Swipe.live.studio.viewersHeading:0, Swipe.live.questions.dotAsks:1, Swipe.live.questions.dotQuestions:2',
        );
      });

      it('has no dot and a plain name when nothing is open, and says a change politely', async () => {
        const ws = await hosting(HOST({ questions: { items: [], more: 0 } }));
        expect(viewersButton()!.hasAttribute('data-dot')).toBe(false);
        expect(viewersButton()!.getAttribute('aria-label')).toBe(
          'Swipe.live.studio.viewersHeading:0',
        );
        await say(ws, { type: 'questions', items: [asked(1)], more: 4 });
        expect(viewersButton()!.getAttribute('aria-label')).toContain(
          'Swipe.live.questions.dotQuestions:5',
        );
        expect(container.querySelector('output[class*="srOnly"]')!.textContent).toBe(
          'Swipe.live.questions.dotQuestions:5',
        );
      });

      it('has no dot and no part for questions of an API of protocol 3', async () => {
        await hosting({ ...HOST(), v: 3, questions: { items: [asked(1)], more: 0 } });
        expect(viewersButton()!.hasAttribute('data-dot')).toBe(false);
        await click(viewersButton());
        expect(text()).not.toContain('Swipe.live.questions.title');
      });

      it('lists the open questions at the top of the viewers sheet, each with Show and Done named by who asked', async () => {
        await hosting(
          HOST({
            viewers: [{ viewerId: 'p-1', nickname: 'Eva', verified: false, canGuest: true }],
          }),
        );
        await click(viewersButton());
        const part = container.querySelector('dialog section')!;
        expect(part.querySelector('h3')!.textContent).toBe('Swipe.live.questions.title');
        const rows = [...part.querySelectorAll('li')];
        expect(rows).toHaveLength(2);
        expect(
          [...rows[0]!.querySelectorAll('button')].map((b) => b.getAttribute('aria-label')),
        ).toEqual(['Swipe.live.questions.showNamed', 'Swipe.live.questions.doneNamed']);
        const people = container.querySelector('dialog ul[class*="viewerList"]')!;
        expect(
          part.compareDocumentPosition(people) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      });

      it('shows a question, marks the one on screen, and ends it from the sheet or from the cross', async () => {
        const ws = await hosting(HOST());
        await click(viewersButton());
        await click(buttonWith('Swipe.live.questions.show'));
        expect(sentOf(ws, 'question-show')).toEqual([{ type: 'question-show', id: ID(1) }]);
        await say(ws, {
          type: 'question-shown',
          question: { id: ID(1), from: { nickname: 'Ana', verified: false }, text: 'Pregunta Ana' },
        });
        const first = container.querySelector('dialog section li')!;
        expect(first.getAttribute('aria-current')).toBe('true');
        expect(first.querySelector('button')!.disabled).toBe(true);
        await click(first.querySelectorAll('button')[1]);
        expect(sentOf(ws, 'question-done')).toEqual([{ type: 'question-done', id: ID(1) }]);
        await click(buttonWith('Swipe.live.closeSheet'));
        // The host's cross on the line under the title.
        await click(container.querySelector('[data-live-question] button'));
        expect(sentOf(ws, 'question-done')).toHaveLength(2);
      });

      it('says how many more there are than the oldest it lists', async () => {
        await hosting(HOST({ questions: { items: [asked(1)], more: 7 } }));
        await click(viewersButton());
        expect(text()).toContain('Swipe.live.questions.more:7');
      });

      it('follows the list the room sends, also while the sheet is open', async () => {
        const ws = await hosting(HOST());
        await click(viewersButton());
        await say(ws, { type: 'questions', items: [asked(2, 'Luis')], more: 0 });
        expect(container.querySelectorAll('dialog section li')).toHaveLength(1);
        await say(ws, { type: 'questions', items: [], more: 0 });
        expect(container.querySelector('dialog section')).toBeNull();
      });

      it('names and unnames a moderator from a row, with the person in the button’s name', async () => {
        const ws = await hosting(
          HOST({
            questions: { items: [], more: 0 },
            viewers: [
              { viewerId: 'p-1', nickname: 'Ana', verified: false, canMod: true, moderator: false },
              { viewerId: 'p-2', nickname: 'Luis', verified: false, canMod: true, moderator: true },
              { viewerId: 'p-3', nickname: 'Old', verified: false, canMod: false },
            ],
          }),
        );
        await click(viewersButton());
        const rows = [...container.querySelectorAll('dialog li')];
        const naming = (row: Element) =>
          row.querySelector<HTMLButtonElement>('button[aria-label$="akeNamed"]');
        const options = (row: Element) =>
          row.querySelector<HTMLButtonElement>('button[aria-expanded]');
        // Closed: the name and one "…" button, nothing else.
        expect(naming(rows[0]!)).toBeNull();
        expect(options(rows[0]!)!.getAttribute('aria-label')).toBe(
          'Swipe.live.moderator.optionsFor',
        );
        expect(options(rows[0]!)!.getAttribute('aria-expanded')).toBe('false');
        await click(options(rows[0]!));
        expect(options(rows[0]!)!.getAttribute('aria-expanded')).toBe('true');
        // One row is open at a time.
        await click(options(rows[1]!));
        expect(options(rows[0]!)!.getAttribute('aria-expanded')).toBe('false');
        expect(options(rows[1]!)!.getAttribute('aria-expanded')).toBe('true');
        await click(options(rows[0]!));
        expect(naming(rows[1]!)).toBeNull();
        expect(naming(rows[0]!)!.textContent).toBe('Swipe.live.moderator.make');
        expect(naming(rows[0]!)!.getAttribute('aria-label')).toBe('Swipe.live.moderator.makeNamed');
        expect(rows[1]!.textContent).toContain('Swipe.live.moderator.label');
        await click(naming(rows[0]!));
        // Naming closes the options; a person who cannot be named has no button under theirs.
        expect(naming(rows[0]!)).toBeNull();
        await click(options(rows[2]!));
        expect(naming(rows[2]!)).toBeNull();
        await click(options(rows[1]!));
        expect(naming(rows[1]!)!.textContent).toBe('Swipe.live.moderator.unmake');
        await click(naming(rows[1]!));
        expect(sentOf(ws, 'moderator')).toEqual([
          { type: 'moderator', viewerId: 'p-1', on: true },
          { type: 'moderator', viewerId: 'p-2', on: false },
        ]);
        // The row changes when the room says so, not before.
        expect(container.querySelectorAll('dialog li')[0]!.textContent).not.toContain(
          'Swipe.live.moderator.label',
        );
        await say(ws, { type: 'moderator', viewerId: 'p-1', on: true });
        expect(container.querySelectorAll('dialog li')[0]!.textContent).toContain(
          'Swipe.live.moderator.label',
        );
      });

      it('closes the options with Escape before the sheet, and the focus goes back to "…"', async () => {
        await hosting(
          HOST({
            viewers: [
              { viewerId: 'p-1', nickname: 'Ana', verified: false, canMod: true, moderator: false },
            ],
          }),
        );
        await click(viewersButton());
        const more = () =>
          container.querySelector<HTMLButtonElement>('dialog button[aria-expanded]')!;
        await click(more());
        expect(container.querySelector('dialog [id^="live-options-list"]')).not.toBeNull();
        await act(async () => {
          container
            .querySelector('dialog')!
            .dispatchEvent(new Event('cancel', { cancelable: true }));
        });
        expect(container.querySelector('dialog [id^="live-options-list"]')).toBeNull();
        expect(dialog()).not.toBeNull();
        expect(document.activeElement).toBe(more());
        await act(async () => {
          container
            .querySelector('dialog')!
            .dispatchEvent(new Event('cancel', { cancelable: true }));
        });
        expect(dialog()).toBeNull();
      });

      it('names the person in each removal, has no popup claim, and closes the options with their row', async () => {
        const ws = await hosting(
          HOST({
            viewers: [
              { viewerId: 'p-1', nickname: 'Ana', verified: false, canMod: true, moderator: false },
            ],
          }),
        );
        await click(viewersButton());
        const more = () => container.querySelector<HTMLButtonElement>('dialog li [aria-expanded]')!;
        expect(more().hasAttribute('aria-haspopup')).toBe(false);
        await click(more());
        expect(
          container.querySelector('dialog button[aria-label="Swipe.live.moderator.removeNamed"]'),
        ).not.toBeNull();
        expect(
          container.querySelector(
            'dialog button[aria-label="Swipe.live.moderator.removeBlockNamed"]',
          ),
        ).not.toBeNull();
        await say(ws, { type: 'viewers', list: [] });
        await say(ws, {
          type: 'viewers',
          list: [{ viewerId: 'p-1', nickname: 'Ana', verified: false, canMod: true }],
        });
        expect(more().getAttribute('aria-expanded')).toBe('false');
      });

      it('has no naming with an API of protocol 3, even if the rows carry the flags', async () => {
        await hosting({
          v: 3,
          viewers: [{ viewerId: 'p-1', nickname: 'Ana', verified: false, canMod: true }],
        });
        await click(viewersButton());
        await click(container.querySelector('dialog button[aria-expanded]'));
        expect(container.querySelector('button[aria-label$="akeNamed"]')).toBeNull();
      });

      it('says a short word when a naming does not happen', async () => {
        const ws = await hosting(HOST());
        await say(ws, { type: 'error', code: 'UNAVAILABLE' });
        expect(text()).toContain('Swipe.live.guest.refused');
        await say(ws, { type: 'error', code: 'VIEWER_GONE' });
        expect(text()).toContain('Swipe.live.moderator.gone');
      });

      it('has the same six buttons as before: no button was added for any of it', async () => {
        await hosting(HOST());
        expect(controls()).toHaveLength(6);
      });
    });
  });

  describe('a Live with no title', () => {
    it('draws no empty heading, and the room is named by its host', async () => {
      await act(async () => {
        root.render(
          <LiveViewer
            locale="es"
            stream={{ ...sampleStream, title: '' }}
            blur={false}
            ticketAction={vi.fn().mockResolvedValue({ ok: false, reason: 'error' })}
            reportAction={vi.fn()}
          />,
        );
      });
      expect(container.querySelector('h1')).toBeNull();
      const layer = container.querySelector('[data-live-layer]')!;
      const named = document.getElementById(layer.getAttribute('aria-labelledby')!);
      expect(named?.textContent).toBe('Host_1');
    });

    it('starts with one tap, sending the title only when it was typed', async () => {
      const startAction = vi.fn().mockResolvedValue({ ok: false, message: 'no' });
      await act(async () => {
        root.render(
          <LiveStudio
            locale="es"
            nickname="Host_1"
            blur={false}
            startAction={startAction}
            endAction={vi.fn()}
          />,
        );
      });
      const form = container.querySelector<HTMLFormElement>('form')!;
      const submit = () =>
        act(async () => {
          form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        });
      await submit();
      expect(startAction).toHaveBeenLastCalledWith('es', { fallbackTitle: 'Host_1' });
      const input = container.querySelector<HTMLInputElement>('#live-title')!;
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        setter.call(input, '  Un título  ');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await submit();
      expect(startAction).toHaveBeenLastCalledWith('es', {
        title: 'Un título',
        fallbackTitle: 'Host_1',
      });
    });
  });

  // ------------------------------------------------------------------------ guests

  describe('guests on camera', () => {
    const OPEN = { v: 3, guests: { open: true, on: [] }, guestYou: { state: 'viewer' } };
    const view = () => rooms.at(-1)!.source as LiveWatchView;
    const tracksStopped = () =>
      videoTrack.stop.mock.calls.length > 0 && audioTrack.stop.mock.calls.length > 0;

    async function viewer(ready: Record<string, unknown> = OPEN) {
      const ticketAction = vi.fn().mockResolvedValue({
        ok: true,
        ticket: {
          ticket: 'viewer-ticket-1234567890',
          expiresIn: 30,
          role: 'viewer',
          livekit: { url: 'wss://rtc.test', token: 'media-token' },
        },
      });
      const { ws } = await startViewer(ticketAction);
      await act(async () => ws.emitOpen());
      await say(ws, { type: 'ready', role: 'viewer', selfId: 'v-1', viewerCount: 1, ...ready });
      return { ws, ticketAction };
    }

    const you = (ws: FakeWebSocket, state: string, why?: string) =>
      say(ws, { type: 'guest-you', state, ...(why ? { why } : {}) });
    const ask = () => buttonWith('Swipe.live.guest.ask')!;
    const goLive = () =>
      [...container.querySelectorAll('button')].find(
        (item) => item.textContent === 'Swipe.live.guest.goLive',
      )!;

    /** Offered, the camera open, "Go live" pressed and the server's yes: the page is on camera. */
    async function onCamera(ready: Record<string, unknown> = OPEN) {
      const ctx = await viewer(ready);
      await you(ctx.ws, 'offered');
      await advance(0);
      await click(goLive());
      await you(ctx.ws, 'guest');
      return ctx;
    }

    it('keeps the report button and the same six buttons for a guest on camera, with share on', async () => {
      sharing = true;
      await onCamera();
      const row = [...container.querySelectorAll('[data-live-controls] button')];
      expect(row).toHaveLength(6);
      expect(buttonWith('Swipe.live.viewer.report')).toBeDefined();
      expect(buttonWith('Swipe.live.share.more')).toBeUndefined();
    });

    it('keeps a moderator’s tools away while on camera, and brings them back with "Back to watching"', async () => {
      sharing = true;
      const four = {
        ...OPEN,
        v: 4,
        asking: true,
        shown: null,
        moderator: true,
        viewers: [{ viewerId: 'p-1', nickname: 'Ana', verified: false, moderator: false }],
        viewerCount: 1,
      };
      const { ws } = await onCamera(four);
      const row = () => [...container.querySelectorAll('[data-live-controls] button')];
      // The guest's buttons only: no viewers, no question, no more, and the API says the same.
      expect(row()).toHaveLength(6);
      expect(buttonWith('Swipe.live.studio.viewersHeading')).toBeUndefined();
      expect(buttonWith('Swipe.live.ask.title')).toBeUndefined();
      expect(buttonWith('Swipe.live.share.more')).toBeUndefined();
      // Told while on camera, the line comes at once and the tools wait.
      await say(ws, { type: 'moderator-you', on: false });
      await say(ws, { type: 'moderator-you', on: true });
      expect(buttonWith('Swipe.live.studio.viewersHeading')).toBeUndefined();
      await click(buttonWith('Swipe.live.guest.back'));
      await you(ws, 'viewer');
      expect(buttonWith('Swipe.live.studio.viewersHeading')).toBeDefined();
      expect(buttonWith('Swipe.live.share.more')).toBeDefined();
      expect(row()).toHaveLength(5);
    });

    it('has no way to ask against an API that does not say v: 3, and none while the stage is closed', async () => {
      await viewer({ v: 2, pinned: null, commentsOn: true });
      expect(ask()).toBeUndefined();
      await unmount();
      unmounted = false;
      root = createRoot(container);
      await viewer({ ...OPEN, guests: { open: false, on: [] } });
      expect(ask()).toBeUndefined();
    });

    it('asks, shows the request as pressed, and takes it back', async () => {
      const { ws } = await viewer();
      expect(ask().getAttribute('aria-pressed')).toBe('false');
      await click(ask());
      expect(sentOf(ws, 'guest-ask')).toHaveLength(1);
      // Nothing changes on screen until the server says so.
      expect(ask().getAttribute('aria-pressed')).toBe('false');
      await you(ws, 'asking');
      expect(ask().getAttribute('aria-pressed')).toBe('true');
      await click(ask());
      expect(sentOf(ws, 'guest-unask')).toHaveLength(1);
    });

    it('answers an invitation with the same message as asking, and "Not now" takes it back', async () => {
      const { ws } = await viewer();
      await you(ws, 'invited');
      expect(text()).toContain('Swipe.live.guest.invitedYou');
      await click(buttonWith('Swipe.live.guest.join'));
      expect(sentOf(ws, 'guest-ask')).toHaveLength(1);
      await click(buttonWith('Swipe.live.guest.notNow'));
      expect(sentOf(ws, 'guest-unask')).toHaveLength(1);
    });

    it('says "Not now" for a moment after a refusal, and then no more', async () => {
      const { ws } = await viewer();
      await you(ws, 'viewer', 'declined');
      expect(container.querySelector('[data-stage-line="not-now"]')).not.toBeNull();
      await advance(LIVE_NOT_NOW_MS + 1);
      expect(container.querySelector('[data-stage-line="not-now"]')).toBeNull();
      await you(ws, 'viewer', 'left');
      expect(container.querySelector('[data-stage-line="not-now"]')).toBeNull();
    });

    it('opens the camera only for an offer, and sends nothing to anybody before "Go live"', async () => {
      const { ws } = await viewer();
      expect(gum).not.toHaveBeenCalled();
      await you(ws, 'asking');
      expect(gum).not.toHaveBeenCalled();
      await you(ws, 'offered');
      await advance(0);
      expect(gum).toHaveBeenCalledOnce();
      expect(container.querySelector('dialog')).not.toBeNull();
      // The camera is open and the preview shows it; the room still has nothing to send.
      expect(view().source()).toBeNull();
      await click(goLive());
      expect(sentOf(ws, 'guest-go')).toHaveLength(1);
      expect(view().source()).toBeNull();
      expect(videoTrack.stop).not.toHaveBeenCalled();
      // The server's yes is the turn: now the room has the camera and the microphone to send.
      await you(ws, 'guest');
      expect(view().source()?.tracks()).toEqual([videoTrack, audioTrack]);
    });

    it('does not open the camera for a page that was only invited or is asking', async () => {
      const { ws } = await viewer();
      await you(ws, 'invited');
      await you(ws, 'asking');
      expect(gum).not.toHaveBeenCalled();
    });

    it('sends the stage flag with every ticket of a page on camera, also when only the chat recovers', async () => {
      const { ws, ticketAction } = await onCamera();
      expect(ticketAction.mock.calls[0]).toEqual([sampleStream.id, false]);
      await act(async () => ws.close(1006));
      await advance(6_000);
      const again = FakeWebSocket.instances.at(-1)!;
      expect(again).not.toBe(ws);
      expect(ticketAction.mock.calls.at(-1)).toEqual([sampleStream.id, true]);
      // And a page that is not on camera says nothing of it.
      await act(async () => again.emitOpen());
      await say(again, { type: 'ready', role: 'viewer', selfId: 'v-1', viewerCount: 1, ...OPEN });
      await act(async () => again.close(1006));
      await advance(6_000);
      expect(ticketAction.mock.calls.at(-1)).toEqual([sampleStream.id, false]);
    });

    it('sends the stage flag for a page that pressed "Go live" and has no answer yet', async () => {
      const { ws, ticketAction } = await viewer();
      await you(ws, 'offered');
      await advance(0);
      await click(goLive());
      await act(async () => ws.close(1006));
      await advance(6_000);
      expect(ticketAction.mock.calls.at(-1)).toEqual([sampleStream.id, true]);
    });

    describe('takes the camera and the microphone off at every way out', () => {
      const ways: [string, (ws: FakeWebSocket) => Promise<unknown>][] = [
        ['"Back to watching"', () => click(buttonWith('Swipe.live.guest.back'))],
        ['the host taking the guest off camera', (ws) => you(ws, 'viewer', 'off')],
        ['the turn ending by itself', (ws) => you(ws, 'viewer', 'gone')],
        ['the guest leaving from another page', (ws) => you(ws, 'viewer', 'left')],
        [
          'a reconnected socket that knows no turn',
          (ws) =>
            say(ws, { type: 'ready', role: 'viewer', selfId: 'v-1', viewerCount: 1, ...OPEN }),
        ],
        ['the Live ending', (ws) => say(ws, { type: 'ended' })],
        ['leaving the page', () => unmount()],
      ];

      it.each(ways)('%s', async (_name, leave) => {
        const { ws } = await onCamera();
        expect(view().source()).not.toBeNull();
        await leave(ws);
        expect(tracksStopped()).toBe(true);
        if (!unmounted) expect(view().source()).toBeNull();
      });

      it('"Cancel" in the preview, before anything went on the air', async () => {
        const { ws } = await viewer();
        await you(ws, 'offered');
        await advance(0);
        await click(buttonWith('Swipe.live.guest.cancel'));
        expect(tracksStopped()).toBe(true);
        expect(sentOf(ws, 'guest-back')).toHaveLength(1);
      });

      it('a refusal while the preview is open', async () => {
        const { ws } = await viewer();
        await you(ws, 'offered');
        await advance(0);
        await you(ws, 'viewer', 'refused');
        expect(tracksStopped()).toBe(true);
        expect(container.querySelector('dialog')).toBeNull();
      });

      it('and "Back to watching" tells the server once the camera is gone', async () => {
        const { ws } = await onCamera();
        await click(buttonWith('Swipe.live.guest.back'));
        expect(sentOf(ws, 'guest-back')).toHaveLength(1);
        expect(order.indexOf('stop camera')).toBeGreaterThan(-1);
      });
    });

    it('a page on camera has six buttons and a viewer three, all with a name', async () => {
      const { ws } = await viewer();
      const column = () => container.querySelector('[data-live-controls]');
      const names = () =>
        [...(column()?.querySelectorAll('button, a') ?? [])].map(
          (item) =>
            item.getAttribute('aria-label') || item.getAttribute('title') || item.textContent,
        );
      expect(names()).toHaveLength(3);
      await you(ws, 'offered');
      await advance(0);
      await click(goLive());
      await you(ws, 'guest');
      expect(names()).toHaveLength(6);
      expect(names().every(Boolean)).toBe(true);
    });

    it('does not play the guest of the first ready on a page against an API without v: 3', async () => {
      const { ws } = await viewer({ v: 2, pinned: null, commentsOn: true });
      await you(ws, 'offered');
      await advance(0);
      expect(gum).not.toHaveBeenCalled();
      expect(container.querySelector('dialog')).toBeNull();
    });

    it('is the red stop button that takes a guest back to watching, and the same row as the others', async () => {
      await onCamera();
      const back = buttonWith('Swipe.live.guest.back')!;
      expect(back.className).toContain('danger');
      expect(back.querySelector('svg')).not.toBeNull();
      expect(container.querySelector('[data-live-controls]')!.lastElementChild).toBe(back);
    });

    it('forgets that "Go live" was pressed when the guest goes back, so no later ticket asks for the stage', async () => {
      const { ws, ticketAction } = await viewer();
      await you(ws, 'offered');
      await advance(0);
      await click(goLive());
      await click(buttonWith('Swipe.live.guest.cancel'));
      await act(async () => ws.close(1006));
      await advance(6_000);
      expect(ticketAction.mock.calls.at(-1)).toEqual([sampleStream.id, false]);
    });

    it('offers "Go live" again after a refusal: the button is not left waiting', async () => {
      const { ws } = await viewer();
      await you(ws, 'offered');
      await advance(0);
      await click(goLive());
      expect(goLive().disabled).toBe(true);
      await you(ws, 'viewer', 'refused');
      await you(ws, 'offered');
      await advance(0);
      expect(goLive().disabled).toBe(false);
    });

    describe('a person who leaves does not wait for the server', () => {
      const stageFlag = (ticketAction: ReturnType<typeof vi.fn>) => ticketAction.mock.calls.at(-1);

      it('"Back to watching" with the chat down: viewer at once, no guest controls, no stage flag', async () => {
        const { ws, ticketAction } = await onCamera();
        await act(async () => ws.close(1006));
        await click(buttonWith('Swipe.live.guest.back'));
        // Nothing could be sent, and the screen does not wait for it.
        expect(container.querySelector('[data-live-controls]')!.children).toHaveLength(3);
        expect(tracksStopped()).toBe(true);
        expect(view().source()).toBeNull();
        await advance(6_000);
        expect(stageFlag(ticketAction)).toEqual([sampleStream.id, false]);
      });

      it('"Cancel" with the chat down closes the sheet, and a later offer for the same person is declined again', async () => {
        const { ws } = await viewer();
        await you(ws, 'offered');
        await advance(0);
        await act(async () => ws.close(1006));
        await click(buttonWith('Swipe.live.guest.cancel'));
        expect(container.querySelector('dialog')).toBeNull();
        expect(sentOf(ws, 'guest-back')).toHaveLength(0);
        await advance(6_000);
        const again = FakeWebSocket.instances.at(-1)!;
        await act(async () => again.emitOpen());
        gum.mockClear();
        await say(again, {
          type: 'ready',
          role: 'viewer',
          selfId: 'v-1',
          viewerCount: 1,
          ...OPEN,
          guestYou: { state: 'offered' },
        });
        // No sheet, no camera, "Go live" is not there waiting, and the server is told again.
        expect(container.querySelector('dialog')).toBeNull();
        expect(gum).not.toHaveBeenCalled();
        expect(sentOf(again, 'guest-back')).toHaveLength(1);
      });

      it('a camera that was still opening when the person cancelled is stopped when it arrives', async () => {
        let arrive: (stream: unknown) => void = () => undefined;
        gum.mockImplementationOnce(() => new Promise((resolve) => (arrive = resolve)));
        const { ws } = await viewer();
        await you(ws, 'offered');
        await advance(0);
        await click(buttonWith('Swipe.live.guest.cancel'));
        await act(async () => arrive(new FakeMediaStream([videoTrack, audioTrack])));
        expect(videoTrack.stop).toHaveBeenCalled();
        expect(audioTrack.stop).toHaveBeenCalled();
        void ws;
      });

      it('"Go live" and "Cancel" at once: the guest turn that the server then answers is taken back', async () => {
        const { ws } = await viewer();
        await you(ws, 'offered');
        await advance(0);
        await click(goLive());
        await click(buttonWith('Swipe.live.guest.cancel'));
        expect(sentOf(ws, 'guest-back')).toHaveLength(1);
        // The server handled the two the other way round: it answers "guest".
        await you(ws, 'guest');
        expect(sentOf(ws, 'guest-back')).toHaveLength(2);
        expect(container.querySelector('[data-live-controls]')!.children).toHaveLength(3);
        expect(view().source()).toBeNull();
        expect(tracksStopped()).toBe(true);
      });

      it('a new request after leaving makes a new offer that works as any other', async () => {
        const { ws } = await viewer();
        await you(ws, 'offered');
        await advance(0);
        await click(buttonWith('Swipe.live.guest.cancel'));
        await you(ws, 'viewer');
        await click(ask());
        await you(ws, 'asking');
        gum.mockClear();
        await you(ws, 'offered');
        await advance(0);
        expect(container.querySelector('dialog')).not.toBeNull();
        expect(gum).toHaveBeenCalledOnce();
      });

      it('an invitation after leaving, answered with "Join", makes a new offer too', async () => {
        const { ws } = await viewer();
        await you(ws, 'offered');
        await advance(0);
        await click(buttonWith('Swipe.live.guest.cancel'));
        await you(ws, 'invited');
        await click(buttonWith('Swipe.live.guest.join'));
        await you(ws, 'offered');
        await advance(0);
        expect(container.querySelector('dialog')).not.toBeNull();
      });

      it('a person the API took off the air after their turn joins back once, with a plain ticket', async () => {
        const { ws, ticketAction } = await onCamera();
        await you(ws, 'viewer', 'off');
        // The turn ended and the media stayed: the API removes the guest, the chat says nothing.
        await act(async () => rooms.at(-1)!.events.onLost('removed'));
        expect(container.querySelector('[data-live-controls]')!.children).toHaveLength(3);
        expect(tracksStopped()).toBe(true);
        await advance(2_000 + 6_000);
        expect(stageFlag(ticketAction)).toEqual([sampleStream.id, false]);
        expect(text()).not.toContain('Swipe.live.viewer.ended');
      });

      it('a person who cancels before the answer to "Go live" is not told that the Live ended', async () => {
        const { ws, ticketAction } = await viewer();
        await you(ws, 'offered');
        await advance(0);
        await click(goLive());
        // The chat drops with the turn open and unknown here, and the person gives up.
        await act(async () => ws.close(1006));
        await click(buttonWith('Swipe.live.guest.cancel'));
        // The plain ticket of the recovery ends the turn; the API then takes the page off the media.
        await advance(6_000);
        expect(stageFlag(ticketAction)).toEqual([sampleStream.id, false]);
        const again = FakeWebSocket.instances.at(-1)!;
        await act(async () => again.emitOpen());
        await say(again, { type: 'ready', role: 'viewer', selfId: 'v-1', viewerCount: 1, ...OPEN });
        await act(async () => rooms.at(-1)!.events.onLost('removed'));
        await advance(2_000 + 6_000);
        expect(text()).not.toContain('Swipe.live.viewer.ended');
      });

      it('a removal whose turn went to another tab or another Live is the end of this page', async () => {
        const { ws, ticketAction } = await onCamera();
        await you(ws, 'viewer', 'gone');
        const asked = ticketAction.mock.calls.length;
        await act(async () => rooms.at(-1)!.events.onLost('removed'));
        await advance(2_000 + 6_000);
        // Going back would throw the other page out, and that one this one, in turns.
        expect(ticketAction).toHaveBeenCalledTimes(asked);
        expect(text()).toContain('Swipe.live.viewer.ended');
      });

      it('counts the time off the air from the first plain ticket, not from "Back" with the chat down', async () => {
        const { ws, ticketAction } = await onCamera();
        const answer = await ticketAction(sampleStream.id, true);
        let down = true;
        ticketAction.mockImplementation(async () =>
          down ? { ok: false, reason: 'error' } : answer,
        );
        await act(async () => ws.close(1006));
        await click(buttonWith('Swipe.live.guest.back'));
        // The network is down for longer than the window: the ticket that ends the turn is later.
        await advance(LIVE_OFF_AIR_MS + 1_000);
        down = false;
        await advance(8_000);
        const again = FakeWebSocket.instances.at(-1)!;
        await act(async () => again.emitOpen());
        await say(again, { type: 'ready', role: 'viewer', selfId: 'v-1', viewerCount: 1, ...OPEN });
        const asked = ticketAction.mock.calls.length;
        await act(async () => rooms.at(-1)!.events.onLost('removed'));
        await advance(2_000 + 16_000);
        expect(ticketAction.mock.calls.length).toBeGreaterThan(asked);
        expect(text()).not.toContain('Swipe.live.viewer.ended');
      });

      it('a guest that this page never asked for is taken back, and one in a good turn stays', async () => {
        const { ws } = await viewer();
        gum.mockClear();
        await you(ws, 'guest');
        expect(sentOf(ws, 'guest-back')).toHaveLength(1);
        expect(container.querySelector('[data-live-controls]')!.children).toHaveLength(3);
        expect(view().source()).toBeNull();
        await unmount();
        unmounted = false;
        FakeWebSocket.instances.length = 0;
        root = createRoot(container);
        const good = await onCamera();
        await say(good.ws, {
          type: 'ready',
          role: 'viewer',
          selfId: 'v-1',
          viewerCount: 1,
          ...OPEN,
          guestYou: { state: 'guest' },
        });
        expect(sentOf(good.ws, 'guest-back')).toHaveLength(0);
        expect(container.querySelector('[data-live-controls]')!.children.length).toBeGreaterThan(3);
      });

      it('"Not now" to an invitation is a viewer at once', async () => {
        const { ws } = await viewer();
        await you(ws, 'invited');
        await click(buttonWith('Swipe.live.guest.notNow'));
        expect(container.querySelector('[data-stage-line="invitation"]')).toBeNull();
        expect(sentOf(ws, 'guest-unask')).toHaveLength(1);
      });

      it('a "Go live" the server never answers is given up after a while', async () => {
        const { ws } = await viewer();
        await you(ws, 'offered');
        await advance(0);
        await click(goLive());
        expect(goLive().disabled).toBe(true);
        await advance(LIVE_GO_WAIT_MS + 1);
        expect(container.querySelector('dialog')).toBeNull();
        expect(sentOf(ws, 'guest-back')).toHaveLength(1);
        expect(tracksStopped()).toBe(true);
        expect(text()).toContain('Swipe.live.guest.refused');
      });
    });

    it("shows the errors of a guest's camera, as the host sees them", async () => {
      const { ws } = await onCamera();
      gum.mockRejectedValueOnce(new Error('busy'));
      await click(buttonWith('Swipe.live.studio.flipCam'));
      await advance(0);
      expect(text()).toContain('Swipe.live.errors.');
      void ws;
    });

    it('says something short, once, when the stage is full or the answer is no', async () => {
      const { ws } = await viewer();
      await say(ws, { type: 'error', code: 'GUEST_FULL' });
      expect(text()).toContain('Swipe.live.guest.full');
      await advance(LIVE_GUEST_ERROR_MS + 1);
      expect(text()).not.toContain('Swipe.live.guest.full');
      await say(ws, { type: 'error', code: 'GUEST_REFUSED' });
      expect(text()).toContain('Swipe.live.guest.refused');
    });

    it('does not clear a later error of another thing when its short text expires', async () => {
      const { ws } = await viewer();
      await say(ws, { type: 'error', code: 'GUEST_FULL' });
      await advance(LIVE_GUEST_ERROR_MS - 1_000);
      await say(ws, { type: 'error', code: 'RATE_LIMIT' });
      await advance(2_000);
      expect(text()).toContain('Swipe.live.errors.rateLimit');
    });

    it('keeps an offer that comes while the report is open until it closes', async () => {
      const { ws } = await viewer();
      await click(buttonWith('Swipe.live.viewer.report'));
      expect(container.querySelector('dialog')).not.toBeNull();
      await you(ws, 'offered');
      await advance(0);
      // The report is still what is open, and the camera has not been asked for.
      expect(text()).toContain('Swipe.live.viewer.report');
      expect(buttonWith('Swipe.live.guest.goLive')).toBeUndefined();
      expect(gum).not.toHaveBeenCalled();
      await click(container.querySelector('dialog button[aria-label="Swipe.live.closeSheet"]'));
      await advance(0);
      expect(gum).toHaveBeenCalledOnce();
      expect(goLive()).toBeDefined();
    });

    it('has the line of requests and invitations in a live region that is always there', async () => {
      const { ws } = await viewer();
      const slot = () => container.querySelector('[class*="stageSlot"]');
      const region = slot();
      expect(region).not.toBeNull();
      expect(region!.children).toHaveLength(0);
      await you(ws, 'invited');
      // The same element: one that appears together with its text is not read out.
      expect(slot()).toBe(region);
      expect(region!.getAttribute('aria-live')).toBe('polite');
      expect(region!.querySelector('[data-stage-line="invitation"]')).not.toBeNull();
    });

    it('keeps the sound when a play is only interrupted by a new source', async () => {
      const { ws } = await viewer();
      playSpy.mockRejectedValueOnce(new DOMException('', 'AbortError'));
      await click(buttonWith('Swipe.live.viewer.unmute'));
      // The button still offers to mute: the sound is on.
      expect(buttonWith('Swipe.live.viewer.mute')).toBeDefined();
      expect(container.querySelector('video')!.muted).toBe(false);
      void ws;
    });

    it('plays muted, and says so in the sound button, when the browser refuses sound', async () => {
      const { ws } = await viewer();
      playSpy.mockRejectedValueOnce(new DOMException('', 'NotAllowedError'));
      await click(buttonWith('Swipe.live.viewer.unmute'));
      expect(buttonWith('Swipe.live.viewer.unmute')).toBeDefined();
      expect(container.querySelector('video')!.muted).toBe(true);
      void ws;
    });

    describe('the pictures', () => {
      const layer = () => container.querySelector<HTMLElement>('[data-live-layer]')!;
      const host = { nickname: 'Host_1', verified: true };
      const guestOf = (slot: number, verified = false) => ({
        nickname: `Guest${slot}`,
        verified,
        slot,
        id: `turn-${slot}`,
        viewerId: `sock-${slot}`,
      });
      const videos = () => [...container.querySelectorAll('figure[data-slot] video')];

      it('are given a place of their own only while there is more than one, and the Live of one picture is as it was', async () => {
        const { ws } = await viewer();
        expect(layer().getAttribute('data-stage')).toBeNull();
        expect(container.querySelector('[data-count]')!.getAttribute('data-count')).toBe('1');
        await say(ws, { type: 'guests', open: true, on: [guestOf(1)] });
        expect(layer().getAttribute('data-stage')).toBe('many');
        expect(container.querySelector('[data-count]')!.getAttribute('data-count')).toBe('2');
        await say(ws, { type: 'guests', open: true, on: [] });
        expect(layer().getAttribute('data-stage')).toBeNull();
      });

      it('keep their video elements when a guest comes or goes: no picture goes black', async () => {
        const { ws } = await viewer();
        const [hostVideo] = videos();
        expect(hostVideo).toBeDefined();
        await say(ws, { type: 'guests', open: true, on: [guestOf(1)] });
        const first = container.querySelector('figure[data-slot="1"] video');
        expect(videos()[0]).toBe(hostVideo);
        await say(ws, { type: 'guests', open: true, on: [guestOf(1), guestOf(2)] });
        expect(videos()[0]).toBe(hostVideo);
        expect(container.querySelector('figure[data-slot="1"] video')).toBe(first);
        // The first one goes: the host and the second keep theirs, in their order.
        const second = container.querySelector('figure[data-slot="2"] video');
        await say(ws, { type: 'guests', open: true, on: [guestOf(2)] });
        expect(videos()[0]).toBe(hostVideo);
        expect(container.querySelector('figure[data-slot="2"] video')).toBe(second);
        await say(ws, { type: 'guests', open: true, on: [] });
        expect(videos()[0]).toBe(hostVideo);
        // The media room was given the host's element once, and is not opened again for any of it.
        expect(rooms).toHaveLength(1);
      });

      it("keep the host page's own picture too, with no rise of a new camera", async () => {
        const ws = await hosting({ v: 3, guests: { open: true, on: [] } });
        const own = videos()[0];
        await say(ws, { type: 'guests', open: true, on: [guestOf(1), guestOf(2), guestOf(3)] });
        expect(container.querySelector('[data-count]')!.getAttribute('data-count')).toBe('4');
        expect(videos()[0]).toBe(own);
        await say(ws, { type: 'guests', open: true, on: [] });
        expect(videos()[0]).toBe(own);
        expect(gum).toHaveBeenCalledOnce();
      });

      it('show "Off camera" in the place of the name, in one piece, with no badge, for the keyboard', async () => {
        const ws = await hosting({ v: 3, guests: { open: true, on: [guestOf(1, true)] } });
        const tile = () => container.querySelector('figure[data-slot="1"]')!;
        // The name, alone: no badge and no icon in the pill.
        const labels = () => [...tile().querySelectorAll('button')].map((item) => item.textContent);
        expect(labels()).toEqual(['Guest1']);
        expect(tile().querySelector('svg, img')).toBeNull();
        await click(tile());
        expect(labels()).toEqual(['Swipe.live.guest.off']);
        // The focus is on it, and it does not go away from under the keyboard.
        expect(document.activeElement).toBe(tile().querySelector('button'));
        await advance(LIVE_OFF_BUTTON_MS * 3);
        expect(labels()).toEqual(['Swipe.live.guest.off']);
        // Once the focus has gone it goes by itself.
        await act(async () => (document.activeElement as HTMLElement).blur());
        await advance(LIVE_OFF_BUTTON_MS + 1);
        expect(labels()).toEqual(['Guest1']);
        void ws;
      });

      it('lets the host tap the name too, with the keyboard', async () => {
        const ws = await hosting({ v: 3, guests: { open: true, on: [guestOf(1)] } });
        const name = container.querySelector<HTMLElement>('figure[data-slot="1"] button')!;
        await click(name);
        await click(buttonWith('Swipe.live.guest.off'));
        expect(sentOf(ws, 'guest-off')).toEqual([{ type: 'guest-off', id: 'turn-1' }]);
        void host;
      });
    });

    describe('the host', () => {
      const HOST_V3 = {
        v: 3,
        guests: { open: true, on: [] },
        guestAsks: {
          asks: [{ viewerId: 'sock-9', nickname: 'Eve', verified: false }],
          more: 0,
          invited: [],
        },
      };
      const turn = { nickname: 'Ana', verified: false, slot: 1, id: 'turn-1', viewerId: 'sock-1' };

      it('answers the oldest request from the line over the comment box', async () => {
        const ws = await hosting(HOST_V3);
        expect(container.querySelector('[data-stage-line="request"]')).not.toBeNull();
        expect(text()).toContain('Swipe.live.guest.wants');
        await click(buttonWith('Swipe.live.guest.accept'));
        expect(sentOf(ws, 'guest-accept')).toEqual([{ type: 'guest-accept', viewerId: 'sock-9' }]);
        await click(buttonWith('Swipe.live.guest.decline'));
        expect(sentOf(ws, 'guest-decline')).toEqual([
          { type: 'guest-decline', viewerId: 'sock-9' },
        ]);
      });

      it('shows no request and no guest against an API that does not say v: 3', async () => {
        await hosting({ v: 2, pinned: null, commentsOn: true, guestAsks: HOST_V3.guestAsks });
        expect(container.querySelector('[data-stage-line]')).toBeNull();
      });

      it('takes a guest off camera from the name, with the id of the turn, after a tap', async () => {
        const ws = await hosting({
          ...HOST_V3,
          guestAsks: undefined,
          guests: { open: true, on: [turn] },
        });
        expect(buttonWith('Swipe.live.guest.off')).toBeUndefined();
        await click(container.querySelector('figure[data-slot="1"]'));
        await click(buttonWith('Swipe.live.guest.off'));
        expect(sentOf(ws, 'guest-off')).toEqual([{ type: 'guest-off', id: 'turn-1' }]);
        expect(buttonWith('Swipe.live.guest.off')).toBeUndefined();
      });

      it('says the short refusal, not the pinning one, when the comment to invite is gone', async () => {
        const ws = await hosting(HOST_V3);
        await say(ws, { type: 'comment', id: COMMENT_ID, from: ANA, text: 'Hola a todos' });
        const line = [...container.querySelectorAll('li')].find((li) =>
          li.textContent?.includes('Hola'),
        )!;
        await click(line.querySelector('button'));
        await click(buttonWith('Swipe.live.guest.invite'));
        expect(sentOf(ws, 'guest-invite')).toHaveLength(1);
        await say(ws, { type: 'error', code: 'COMMENT_GONE' });
        expect(text()).toContain('Swipe.live.guest.refused');
        expect(text()).not.toContain('Swipe.live.errors.commentGone');
      });

      it('brings the sound of the guests back at the next tap when the browser refused it', async () => {
        await hosting({ ...HOST_V3, guestAsks: undefined, guests: { open: true, on: [turn] } });
        const guest = container.querySelector<HTMLVideoElement>('figure[data-slot="1"] video')!;
        guest.muted = true;
        await act(async () => rooms.at(-1)!.events.onSoundBlocked?.());
        expect(guest.muted).toBe(true);
        await act(async () => {
          document.dispatchEvent(new Event('click'));
        });
        expect(guest.muted).toBe(false);
      });

      it('goes on muted when the browser refuses the sound again, and tries at the next tap', async () => {
        await hosting({ ...HOST_V3, guestAsks: undefined, guests: { open: true, on: [turn] } });
        const guest = container.querySelector<HTMLVideoElement>('figure[data-slot="1"] video')!;
        const play = vi
          .spyOn(guest, 'play')
          .mockRejectedValueOnce(new DOMException('', 'NotAllowedError'))
          .mockResolvedValue(undefined);
        await act(async () => rooms.at(-1)!.events.onSoundBlocked?.());
        await act(async () => void document.dispatchEvent(new Event('click')));
        expect(guest.muted).toBe(true);
        expect(play).toHaveBeenCalledTimes(2);
        await act(async () => void document.dispatchEvent(new Event('click')));
        expect(guest.muted).toBe(false);
      });

      it('lets the button of "Off camera" go by itself after a tap or a click', async () => {
        await hosting({ ...HOST_V3, guestAsks: undefined, guests: { open: true, on: [turn] } });
        await tap(container.querySelector('figure[data-slot="1"]'));
        expect(buttonWith('Swipe.live.guest.off')).toBeDefined();
        // A pointer does not move the focus: nothing holds the button there.
        expect(document.activeElement).not.toBe(buttonWith('Swipe.live.guest.off'));
        await advance(LIVE_OFF_BUTTON_MS + 1);
        expect(buttonWith('Swipe.live.guest.off')).toBeUndefined();
      });

      it('draws one tile for the host and one for each guest, in order of place', async () => {
        await hosting({
          ...HOST_V3,
          guests: { open: true, on: [{ ...turn, slot: 3, nickname: 'Eve' }, turn] },
        });
        const slots = [...container.querySelectorAll('figure[data-slot]')].map((item) =>
          item.getAttribute('data-slot'),
        );
        expect(slots).toEqual(['0', '1', '3']);
        expect(container.querySelector('[data-count]')?.getAttribute('data-count')).toBe('3');
      });
    });
  });
});
