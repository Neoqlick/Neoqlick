// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UPRIGHT_SETTLE_MS } from '@/lib/live-layer';
import { LiveStudio } from './LiveStudio';
import { LiveViewer } from './LiveViewer';

const reportError = vi.hoisted(() => vi.fn());
vi.mock('@/components/layout/ErrorReporter', () => ({ reportBrowserError: reportError }));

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

class FakeSender {
  replaceTrack = vi.fn(async (track: MediaStreamTrack) => {
    this.track = track;
  });
  getParameters = vi.fn(() => ({ encodings: [] as Array<Record<string, unknown>> }));
  setParameters = vi.fn(async () => {
    this.pc.log.push('setParameters');
  });

  constructor(
    public track: MediaStreamTrack,
    private readonly pc: FakePeerConnection,
  ) {}
}

class FakePeerConnection {
  static instances: FakePeerConnection[] = [];
  /** The next this-many setRemoteDescription calls reject (a rebuilt DTLS session). */
  static remoteFailures = 0;

  config: RTCConfiguration;
  log: string[] = [];
  signalingState: RTCSignalingState = 'stable';
  connectionState: RTCPeerConnectionState = 'new';
  localDescription: RTCSessionDescriptionInit | null = null;
  remoteDescription: RTCSessionDescriptionInit | null = null;
  ontrack: ((event: { streams: MediaStream[]; track: MediaStreamTrack }) => void) | null = null;
  onicecandidate: ((event: { candidate: RTCIceCandidate | null }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  senders: FakeSender[] = [];
  candidates: unknown[] = [];
  restartIceCalls = 0;
  closed = false;
  /** Holds setRemoteDescription until a test lets it go. */
  remoteGate: Promise<void> | null = null;
  /** Holds createOffer, and optionally makes it fail, until a test lets it go. */
  offerGate: Promise<void> | null = null;
  offerFails = false;
  localFails = false;

  constructor(config: RTCConfiguration) {
    this.config = config;
    FakePeerConnection.instances.push(this);
  }

  get addedTracks(): MediaStreamTrack[] {
    return this.senders.map((sender) => sender.track);
  }

  addTrack(track: MediaStreamTrack): void {
    this.senders.push(new FakeSender(track, this));
  }

  getSenders(): FakeSender[] {
    return this.senders;
  }

  async createOffer(): Promise<RTCSessionDescriptionInit> {
    this.log.push('createOffer');
    await this.offerGate;
    if (this.offerFails) throw new Error('offer failed');
    return { type: 'offer', sdp: 'v=0-offer' };
  }

  async createAnswer(): Promise<RTCSessionDescriptionInit> {
    this.log.push('createAnswer');
    return { type: 'answer', sdp: 'v=0-answer' };
  }

  async setLocalDescription(desc: RTCSessionDescriptionInit): Promise<void> {
    this.log.push('setLocalDescription');
    if (this.localFails) throw new Error('local failed');
    this.localDescription = desc;
    this.signalingState = desc.type === 'offer' ? 'have-local-offer' : 'stable';
  }

  async setRemoteDescription(desc: RTCSessionDescriptionInit): Promise<void> {
    this.log.push('setRemoteDescription');
    await this.remoteGate;
    if (FakePeerConnection.remoteFailures > 0) {
      FakePeerConnection.remoteFailures -= 1;
      throw new Error('InvalidAccessError');
    }
    this.remoteDescription = desc;
    this.signalingState = desc.type === 'offer' ? 'have-remote-offer' : 'stable';
  }

  async addIceCandidate(candidate: unknown): Promise<void> {
    this.log.push('addIceCandidate');
    this.candidates.push(candidate);
  }

  restartIce(): void {
    this.restartIceCalls += 1;
  }

  close(): void {
    this.closed = true;
    this.connectionState = 'closed';
  }

  emitState(state: RTCPeerConnectionState): void {
    this.connectionState = state;
    this.onconnectionstatechange?.();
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

const TURN = [{ urls: ['turn:t.example:3478'], username: 'u', credential: 'c' }];

describe('Swipe Live real-time signaling and playback', () => {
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
    FakePeerConnection.instances = [];
    FakePeerConnection.remoteFailures = 0;
    reportError.mockReset();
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
    vi.stubGlobal('RTCPeerConnection', FakePeerConnection);
    vi.stubGlobal('RTCSessionDescription', function (init: RTCSessionDescriptionInit) {
      return init;
    });
    vi.stubGlobal('RTCIceCandidate', function (init: RTCIceCandidateInit) {
      return init;
    });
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

  async function startHost(ticketExtra: Record<string, unknown> = {}) {
    const startAction = vi.fn().mockResolvedValue({
      ok: true,
      stream: { ...sampleStream, mine: true },
      ticket: {
        ticket: 'host-ticket-1234567890',
        expiresIn: 30,
        role: 'host',
        iceServers: [],
        ...ticketExtra,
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

  const answerFor = (ws: FakeWebSocket, from: string) =>
    say(ws, { type: 'signal', from, data: { sdp: { type: 'answer', sdp: 'v=0-answer' } } });

  it('keeps host WebSocket alive across i18n/RSC re-renders, counts viewers and sends WebRTC offer', async () => {
    const startAction = vi.fn().mockResolvedValue({
      ok: true,
      stream: { ...sampleStream, mine: true },
      ticket: { ticket: 'host-ticket-1234567890', expiresIn: 30, role: 'host', iceServers: [] },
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
    expect(FakePeerConnection.instances).toHaveLength(1);
    expect(FakePeerConnection.instances[0]!.addedTracks).toHaveLength(2);
    expect(hostWs.sent).toContainEqual({
      type: 'signal',
      to: 'viewer-1',
      data: { sdp: { type: 'offer', sdp: 'v=0-offer' } },
    });
  });

  it('unmounting stops every track, closes the socket and every peer', async () => {
    const ws = await hostWithViewers(['v1', 'v2']);
    expect(FakePeerConnection.instances).toHaveLength(2);
    await unmount();
    expect(videoTrack.stop).toHaveBeenCalled();
    expect(audioTrack.stop).toHaveBeenCalled();
    expect(ws.closed).toBe(true);
    expect(FakePeerConnection.instances.every((pc) => pc.closed)).toBe(true);
  });

  it('opens the camera at 360p portrait and 15 fps', async () => {
    await hostWithViewers([]);
    expect(gum.mock.calls[0]![0]).toMatchObject({
      video: { width: { ideal: 360 }, height: { ideal: 640 }, frameRate: { ideal: 15 } },
      audio: true,
    });
  });

  it('caps the video bitrate only after setLocalDescription', async () => {
    await hostWithViewers(['v1']);
    const pc = FakePeerConnection.instances[0]!;
    const video = pc.senders.find((sender) => sender.track.kind === 'video')!;
    expect(video.setParameters).toHaveBeenCalled();
    expect(pc.log.indexOf('setLocalDescription')).toBeGreaterThanOrEqual(0);
    expect(pc.log.indexOf('setLocalDescription')).toBeLessThan(pc.log.indexOf('setParameters'));
  });

  it('creates peers with the ticket policy: relay, from the ticket or from its TURN entry', async () => {
    await startHost({ iceServers: TURN, iceTransportPolicy: 'relay' });
    await act(async () => {
      FakeWebSocket.instances[0]!.emitOpen();
    });
    await say(FakeWebSocket.instances[0]!, {
      type: 'ready',
      role: 'host',
      selfId: 'h',
      viewers: [viewerEntry('v1')],
    });
    expect(FakePeerConnection.instances[0]!.config.iceTransportPolicy).toBe('relay');
    expect(FakePeerConnection.instances[0]!.config.iceServers).toEqual(TURN);
  });

  it('an older API (no policy in the ticket) still gets relay when the ticket has TURN credentials', async () => {
    await startHost({ iceServers: TURN });
    const ws = FakeWebSocket.instances[0]!;
    await act(async () => {
      ws.emitOpen();
    });
    await say(ws, { type: 'ready', role: 'host', selfId: 'h', viewers: [viewerEntry('v1')] });
    expect(FakePeerConnection.instances[0]!.config.iceTransportPolicy).toBe('relay');
  });

  it('a ready list keeps a connected peer and closes the peer of a viewer who left', async () => {
    const ws = await hostWithViewers(['v1', 'v2']);
    const [first, second] = FakePeerConnection.instances;
    await answerFor(ws, 'v1');
    await answerFor(ws, 'v2');
    await act(async () => {
      first!.emitState('connected');
      second!.emitState('connected');
    });
    await advance(10_000);

    // The host socket came back: the server lists only v1.
    await say(ws, { type: 'ready', role: 'host', selfId: 'h', viewers: [viewerEntry('v1')] });

    expect(FakePeerConnection.instances).toHaveLength(2);
    expect(first!.closed).toBe(false);
    expect(second!.closed).toBe(true);
  });

  it('a ready list rebuilds a peer stuck waiting for an answer and creates one for a new viewer', async () => {
    const ws = await hostWithViewers(['v1']);
    const stuck = FakePeerConnection.instances[0]!;
    expect(stuck.signalingState).toBe('have-local-offer');
    await advance(10_000);

    await say(ws, {
      type: 'ready',
      role: 'host',
      selfId: 'h',
      viewers: [viewerEntry('v1'), viewerEntry('v2')],
    });

    expect(stuck.closed).toBe(true);
    expect(FakePeerConnection.instances).toHaveLength(3);
    expect(FakePeerConnection.instances.filter((pc) => !pc.closed)).toHaveLength(2);
  });

  it('the old server replay (ready, then viewer-joined) builds one peer, and never rebuilds a connected one', async () => {
    const ws = await startHost();
    await act(async () => {
      ws.emitOpen();
    });
    await say(ws, { type: 'ready', role: 'host', selfId: 'h', viewers: [viewerEntry('v1')] });
    await say(ws, { type: 'viewer-joined', viewerId: 'v1', nickname: 'v1', verified: false });
    expect(FakePeerConnection.instances).toHaveLength(1);

    await answerFor(ws, 'v1');
    await act(async () => {
      FakePeerConnection.instances[0]!.emitState('connected');
    });
    await advance(10_000);
    await say(ws, { type: 'viewer-joined', viewerId: 'v1', nickname: 'v1', verified: false });
    expect(FakePeerConnection.instances).toHaveLength(1);
    expect(FakePeerConnection.instances[0]!.closed).toBe(false);
  });

  it('a peer that never connects is rebuilt after 15 s, a few times, then left to the viewer', async () => {
    await hostWithViewers(['v1']);
    expect(FakePeerConnection.instances).toHaveLength(1);
    await advance(15_000);
    expect(FakePeerConnection.instances).toHaveLength(2);
    expect(FakePeerConnection.instances[0]!.closed).toBe(true);
    await advance(15_000);
    await advance(15_000);
    expect(FakePeerConnection.instances).toHaveLength(4);
    await advance(15_000);
    expect(FakePeerConnection.instances).toHaveLength(4);
    expect(FakePeerConnection.instances[3]!.closed).toBe(true);
  });

  it('a disconnected peer gets 5 s, then one ICE restart offer', async () => {
    const ws = await hostWithViewers(['v1']);
    const pc = FakePeerConnection.instances[0]!;
    await answerFor(ws, 'v1');
    await act(async () => {
      pc.emitState('connected');
    });
    ws.sent.length = 0;
    await act(async () => {
      pc.emitState('disconnected');
    });
    await advance(4_000);
    expect(pc.restartIceCalls).toBe(0);
    await advance(1_500);
    expect(pc.restartIceCalls).toBe(1);
    expect(ws.sent.filter((m) => m.type === 'signal')).toHaveLength(1);

    // Healed before the grace ended: nothing is restarted.
    await act(async () => {
      pc.emitState('connected');
      pc.emitState('disconnected');
    });
    await advance(2_000);
    await act(async () => {
      pc.emitState('connected');
    });
    await advance(10_000);
    expect(pc.restartIceCalls).toBe(1);
  });

  it('an ICE restart that does not connect in 15 s rebuilds the peer', async () => {
    const ws = await hostWithViewers(['v1']);
    const pc = FakePeerConnection.instances[0]!;
    await answerFor(ws, 'v1');
    await act(async () => {
      pc.emitState('connected');
      pc.emitState('disconnected');
    });
    await advance(5_500);
    expect(pc.restartIceCalls).toBe(1);
    expect(FakePeerConnection.instances).toHaveLength(1);
    await advance(15_000);
    expect(FakePeerConnection.instances).toHaveLength(2);
    expect(pc.closed).toBe(true);
  });

  it('one queued candidate the host peer refuses does not drop the ones after it', async () => {
    const ws = await hostWithViewers(['v1']);
    const pc = FakePeerConnection.instances[0]!;
    await say(ws, { type: 'signal', from: 'v1', data: { candidate: { candidate: 'bad' } } });
    await say(ws, { type: 'signal', from: 'v1', data: { candidate: { candidate: 'good' } } });
    vi.spyOn(pc, 'addIceCandidate').mockRejectedValueOnce(new Error('bad candidate'));
    await answerFor(ws, 'v1');
    expect(pc.candidates).toEqual([{ candidate: 'good' }]);
    expect(reportError).toHaveBeenCalledWith(expect.objectContaining({ message: 'bad candidate' }));
  });

  it('a failed offer of a replaced peer does not delete the entry of its replacement', async () => {
    const ws = await startHost();
    await act(async () => {
      ws.emitOpen();
    });
    // The first peer's offer hangs, then fails after the peer was rebuilt.
    const gate = Promise.withResolvers<void>();
    const original = FakePeerConnection.prototype.createOffer;
    const spy = vi
      .spyOn(FakePeerConnection.prototype, 'createOffer')
      .mockImplementationOnce(async function (this: FakePeerConnection) {
        await gate.promise;
        throw new Error('stale offer');
      })
      .mockImplementation(original);
    await say(ws, { type: 'ready', role: 'host', selfId: 'h', viewers: [viewerEntry('v1')] });
    await advance(15_000);
    expect(FakePeerConnection.instances).toHaveLength(2);
    const replacement = FakePeerConnection.instances[1]!;

    await act(async () => {
      gate.resolve();
    });
    await answerFor(ws, 'v1');
    spy.mockRestore();

    expect(replacement.closed).toBe(false);
    expect(replacement.remoteDescription).toEqual({ type: 'answer', sdp: 'v=0-answer' });
    expect(reportError).not.toHaveBeenCalled();
  });

  it('reports a peer error to the log instead of swallowing it, and drops that peer', async () => {
    const ws = await startHost();
    await act(async () => {
      ws.emitOpen();
    });
    vi.spyOn(FakePeerConnection.prototype, 'createOffer').mockRejectedValueOnce(
      new Error('offer exploded'),
    );
    await say(ws, { type: 'ready', role: 'host', selfId: 'h', viewers: [viewerEntry('v1')] });
    expect(reportError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'offer exploded' }),
    );
    expect(FakePeerConnection.instances[0]!.closed).toBe(true);
  });

  it('reports a failing answer of a current peer', async () => {
    const ws = await hostWithViewers(['v1']);
    FakePeerConnection.remoteFailures = 1;
    await answerFor(ws, 'v1');
    expect(reportError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'InvalidAccessError' }),
    );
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
    const sender = FakePeerConnection.instances[0]!.senders.find(
      (s) => s.replaceTrack.mock.calls.length,
    );
    const from = order.indexOf('getUserMedia (busy)');
    expect(order.slice(from, from + 3)).toEqual([
      'getUserMedia (busy)',
      'stop camera',
      'getUserMedia (rear)',
    ]);
    expect(sender!.track).toBe(next);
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
    const senders = FakePeerConnection.instances[0]!.senders;
    expect(senders.some((sender) => sender.track === upright)).toBe(true);
    expect(senders.some((sender) => sender.track === audioTrack)).toBe(true);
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
    expect(FakePeerConnection.instances[0]!.senders[0]!.track).toBe(restored);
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
    const sender = FakePeerConnection.instances[0]!.senders.find((s) => s.track?.kind === 'video');
    expect(sender!.track).toBe(reopened);
    expect(reopened.enabled).toBe(true);
    expect(buttonWith('Swipe.live.studio.camOff')).toBeDefined();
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
      ticket: { ticket: 'viewer-ticket-1234567890', expiresIn: 30, role: 'viewer', iceServers: [] },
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

  const offer = (ws: FakeWebSocket) =>
    say(ws, { type: 'signal', from: 'host-1', data: { sdp: { type: 'offer', sdp: 'v=0-offer' } } });
  const candidate = (ws: FakeWebSocket, n = 1) =>
    say(ws, { type: 'signal', from: 'host-1', data: { candidate: { candidate: `c${n}` } } });
  const remoteTrack = { kind: 'video', enabled: true } as unknown as MediaStreamTrack;

  it('keeps viewer WebSocket alive across re-renders, answers offer, and plays remote video even without event.streams', async () => {
    const ticketAction = vi.fn().mockResolvedValue({
      ok: true,
      ticket: { ticket: 'viewer-ticket-1234567890', expiresIn: 30, role: 'viewer', iceServers: [] },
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
    const viewerPc = FakePeerConnection.instances[0]!;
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
      viewerWs.emitMessage({
        type: 'signal',
        from: 'host-1',
        data: { sdp: { type: 'offer', sdp: 'v=0-offer' } },
      });
    });
    await act(async () => {
      viewerPc.ontrack?.({ streams: [], track: remoteTrack });
      viewerPc.emitState('connected');
    });

    expect(viewerWs.sent).toContainEqual({
      type: 'signal',
      data: { sdp: { type: 'answer', sdp: 'v=0-answer' } },
    });
    const video = container.querySelector<HTMLVideoElement>('video')!;
    expect(video.srcObject).toBeTruthy();
    expect(playSpy).toHaveBeenCalled();
    expect(container.textContent).toContain('Swipe.live.viewersCount:1');
    expect(container.textContent).not.toContain('Swipe.live.viewer.connecting');
  });

  it('creates the viewer peer with the ticket policy (relay with TURN; all without any)', async () => {
    await startViewer(
      vi.fn().mockResolvedValue({
        ok: true,
        ticket: { ticket: 't'.repeat(20), expiresIn: 30, role: 'viewer', iceServers: TURN },
      }),
    );
    expect(FakePeerConnection.instances[0]!.config.iceTransportPolicy).toBe('relay');
    await unmount();
    root = createRoot(container);
    unmounted = false;
    FakePeerConnection.instances = [];
    await startViewer();
    expect(FakePeerConnection.instances[0]!.config.iceTransportPolicy).toBe('all');
  });

  it('a track alone is not "live": the screen says live when the connection is connected', async () => {
    const { ws } = await startViewer();
    const pc = FakePeerConnection.instances[0]!;
    await say(ws, { type: 'ready', role: 'viewer', selfId: 'v', viewerCount: 1, hostOnline: true });
    await offer(ws);
    await act(async () => {
      pc.ontrack?.({ streams: [], track: remoteTrack });
    });
    expect(text()).toContain('Swipe.live.viewer.connecting');
    await act(async () => {
      pc.emitState('connected');
    });
    expect(text()).not.toContain('Swipe.live.viewer.connecting');
  });

  it('a track does not reset the reconnect counter: a call that never stays connected ends', async () => {
    const ticketAction = vi.fn().mockResolvedValue({
      ok: true,
      ticket: { ticket: 'viewer-ticket-1234567890', expiresIn: 30, role: 'viewer', iceServers: [] },
    });
    await startViewer(ticketAction);
    for (let round = 1; round <= 3; round += 1) {
      const pc = FakePeerConnection.instances.at(-1)!;
      await say(FakeWebSocket.instances.at(-1)!, {
        type: 'ready',
        role: 'viewer',
        selfId: 'v',
        viewerCount: 1,
        hostOnline: true,
      });
      await act(async () => {
        pc.ontrack?.({ streams: [], track: remoteTrack });
        pc.emitState('failed');
      });
      await advance(1_200 * round + 10);
    }
    expect(text()).toContain('Swipe.live.viewer.ended');
    expect(ticketAction).toHaveBeenCalledTimes(3);
  });

  it('a connected call resets the counter, so a later drop reconnects again', async () => {
    const { ticketAction } = await startViewer();
    for (let round = 0; round < 4; round += 1) {
      const pc = FakePeerConnection.instances.at(-1)!;
      await act(async () => {
        pc.emitState('connected');
        pc.emitState('failed');
      });
      await advance(1_300);
    }
    expect(text()).not.toContain('Swipe.live.viewer.ended');
    expect(ticketAction).toHaveBeenCalledTimes(5);
  });

  it('says it waits for the host while the room has none, until the first offer arrives', async () => {
    const { ws } = await startViewer();
    await say(ws, {
      type: 'ready',
      role: 'viewer',
      selfId: 'v',
      viewerCount: 1,
      hostOnline: false,
    });
    expect(text()).toContain('Swipe.live.viewer.waitingHost');
    expect(text()).not.toContain('Swipe.live.viewer.connecting');
    await offer(ws);
    expect(text()).not.toContain('Swipe.live.viewer.waitingHost');
    expect(text()).toContain('Swipe.live.viewer.connecting');
  });

  it('an offer the current peer cannot take rebuilds it once and answers on the new one', async () => {
    const { ws } = await startViewer();
    await say(ws, { type: 'ready', role: 'viewer', selfId: 'v', viewerCount: 1, hostOnline: true });
    FakePeerConnection.remoteFailures = 1;
    await offer(ws);
    expect(FakePeerConnection.instances).toHaveLength(2);
    expect(FakePeerConnection.instances[0]!.closed).toBe(true);
    expect(FakePeerConnection.instances[1]!.remoteDescription).toEqual({
      type: 'offer',
      sdp: 'v=0-offer',
    });
    expect(ws.sent).toContainEqual({
      type: 'signal',
      data: { sdp: { type: 'answer', sdp: 'v=0-answer' } },
    });
    expect(ws.closed).toBe(false);
  });

  it('a second failure goes to the bounded reconnect path and is reported', async () => {
    const { ws, ticketAction } = await startViewer();
    await say(ws, { type: 'ready', role: 'viewer', selfId: 'v', viewerCount: 1, hostOnline: true });
    FakePeerConnection.remoteFailures = 2;
    await offer(ws);
    expect(reportError).toHaveBeenCalled();
    expect(text()).toContain('Swipe.live.viewer.reconnecting');
    expect(ws.closed).toBe(true);
    await advance(1_300);
    expect(ticketAction).toHaveBeenCalledTimes(2);
  });

  it('a candidate that arrives while the peer is being replaced lands on the new peer, in order', async () => {
    const { ws } = await startViewer();
    await say(ws, { type: 'ready', role: 'viewer', selfId: 'v', viewerCount: 1, hostOnline: true });
    await offer(ws);
    const old = FakePeerConnection.instances[0]!;
    expect(old.remoteDescription).not.toBeNull();

    // The host rebuilt its peer: its new offer cannot go on the old pc, and its first candidate
    // follows at once.
    const gate = Promise.withResolvers<void>();
    old.remoteGate = gate.promise;
    FakePeerConnection.remoteFailures = 1;
    await offer(ws);
    await candidate(ws, 7);
    expect(old.candidates).toHaveLength(0);

    await act(async () => {
      gate.resolve();
    });
    const fresh = FakePeerConnection.instances[1]!;
    expect(old.candidates).toHaveLength(0);
    expect(fresh.candidates).toEqual([{ candidate: 'c7' }]);
    expect(fresh.log.indexOf('setRemoteDescription')).toBeLessThan(
      fresh.log.indexOf('addIceCandidate'),
    );
  });

  it('a queued candidate the peer refuses is reported and the answer still goes out', async () => {
    const { ws } = await startViewer();
    await say(ws, { type: 'ready', role: 'viewer', selfId: 'v', viewerCount: 1, hostOnline: true });
    await candidate(ws, 1);
    await candidate(ws, 2);
    const pc = FakePeerConnection.instances[0]!;
    vi.spyOn(pc, 'addIceCandidate').mockRejectedValueOnce(new Error('bad candidate'));
    await offer(ws);
    expect(pc.candidates).toEqual([{ candidate: 'c2' }]);
    expect(ws.sent).toContainEqual({
      type: 'signal',
      data: { sdp: { type: 'answer', sdp: 'v=0-answer' } },
    });
    expect(reportError).toHaveBeenCalledWith(expect.objectContaining({ message: 'bad candidate' }));
  });

  it('a viewer that answered but never connects reconnects by itself after 20 s', async () => {
    const { ws, ticketAction } = await startViewer();
    await say(ws, { type: 'ready', role: 'viewer', selfId: 'v', viewerCount: 1, hostOnline: true });
    await offer(ws);
    const pc = FakePeerConnection.instances[0]!;
    await act(async () => {
      pc.emitState('connecting');
    });
    await advance(19_000);
    expect(ws.closed).toBe(false);
    expect(ticketAction).toHaveBeenCalledTimes(1);
    await advance(1_500);
    expect(ws.closed).toBe(true);
    expect(text()).toContain('Swipe.live.viewer.reconnecting');
    await advance(5_000);
    expect(ticketAction).toHaveBeenCalledTimes(2);
  });

  it('a viewer that connects in time, or heals after a drop, does not reconnect', async () => {
    const { ws, ticketAction } = await startViewer();
    await say(ws, { type: 'ready', role: 'viewer', selfId: 'v', viewerCount: 1, hostOnline: true });
    await offer(ws);
    const pc = FakePeerConnection.instances[0]!;
    await advance(10_000);
    await act(async () => {
      pc.emitState('connected');
    });
    await advance(30_000);
    await act(async () => {
      pc.emitState('disconnected');
    });
    await advance(10_000);
    await act(async () => {
      pc.emitState('connected');
    });
    await advance(30_000);
    expect(ws.closed).toBe(false);
    expect(ticketAction).toHaveBeenCalledTimes(1);
  });

  it('a viewer whose connection drops and never heals reconnects after 20 s', async () => {
    const { ws, ticketAction } = await startViewer();
    await say(ws, { type: 'ready', role: 'viewer', selfId: 'v', viewerCount: 1, hostOnline: true });
    await offer(ws);
    const pc = FakePeerConnection.instances[0]!;
    await act(async () => {
      pc.emitState('connected');
    });
    await act(async () => {
      pc.emitState('disconnected');
    });
    await advance(20_500);
    expect(ws.closed).toBe(true);
    await advance(5_000);
    expect(ticketAction).toHaveBeenCalledTimes(2);
  });

  it('ignores a candidate before the offer and applies it once the remote description is set', async () => {
    const { ws } = await startViewer();
    await say(ws, { type: 'ready', role: 'viewer', selfId: 'v', viewerCount: 1, hostOnline: true });
    await candidate(ws, 1);
    expect(FakePeerConnection.instances[0]!.candidates).toHaveLength(0);
    await offer(ws);
    expect(FakePeerConnection.instances[0]!.candidates).toEqual([{ candidate: 'c1' }]);
  });

  it('unmounting the viewer stops the peer and the socket', async () => {
    const { ws } = await startViewer();
    await unmount();
    expect(ws.closed).toBe(true);
    expect(FakePeerConnection.instances[0]!.closed).toBe(true);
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
          iceServers: [],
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
