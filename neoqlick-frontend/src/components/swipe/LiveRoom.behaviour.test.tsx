// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveStudio } from './LiveStudio';
import { LiveViewer } from './LiveViewer';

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

class FakePeerConnection {
  static instances: FakePeerConnection[] = [];

  connectionState: RTCPeerConnectionState = 'new';
  localDescription: RTCSessionDescriptionInit | null = null;
  remoteDescription: RTCSessionDescriptionInit | null = null;
  ontrack: ((event: { streams: MediaStream[]; track: MediaStreamTrack }) => void) | null = null;
  onicecandidate: ((event: { candidate: RTCIceCandidate | null }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  addedTracks: MediaStreamTrack[] = [];
  closed = false;

  constructor() {
    FakePeerConnection.instances.push(this);
  }

  addTrack(track: MediaStreamTrack): void {
    this.addedTracks.push(track);
  }

  getSenders(): Array<{ track: MediaStreamTrack }> {
    return this.addedTracks.map((track) => ({ track }));
  }

  async createOffer(): Promise<RTCSessionDescriptionInit> {
    return { type: 'offer', sdp: 'v=0-offer' };
  }

  async createAnswer(): Promise<RTCSessionDescriptionInit> {
    return { type: 'answer', sdp: 'v=0-answer' };
  }

  async setLocalDescription(desc: RTCSessionDescriptionInit): Promise<void> {
    this.localDescription = desc;
  }

  async setRemoteDescription(desc: RTCSessionDescriptionInit): Promise<void> {
    this.remoteDescription = desc;
  }

  async addIceCandidate(): Promise<void> {}

  close(): void {
    this.closed = true;
  }
}

class FakeMediaStream {
  private readonly tracks: MediaStreamTrack[] = [];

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

describe('Swipe Live real-time signaling and playback', () => {
  let container: HTMLDivElement;
  let root: Root;
  let playSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    FakeWebSocket.instances = [];
    FakePeerConnection.instances = [];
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

    const videoTrack = {
      kind: 'video',
      enabled: true,
      stop: vi.fn(),
    } as unknown as MediaStreamTrack;
    const audioTrack = {
      kind: 'audio',
      enabled: true,
      stop: vi.fn(),
    } as unknown as MediaStreamTrack;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue(new FakeMediaStream([videoTrack, audioTrack])),
      },
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.unstubAllGlobals();
  });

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
          startAction={startAction}
          endAction={endAction}
        />,
      );
    });

    const input = container.querySelector<HTMLInputElement>('#live-title')!;
    const checkboxes = container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    const form = container.querySelector<HTMLFormElement>('form')!;

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, 'Directo de prueba');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      checkboxes[0]!.click();
      checkboxes[1]!.click();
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
          ticketAction={vi.fn()}
          reportAction={vi.fn()}
        />,
      );
    });

    expect(FakeWebSocket.instances).toHaveLength(1);
    const viewerWs = FakeWebSocket.instances[0]!;
    const viewerPc = FakePeerConnection.instances[0]!;
    expect(viewerWs.closed).toBe(false);

    const remoteTrack = { kind: 'video', enabled: true } as unknown as MediaStreamTrack;
    await act(async () => {
      viewerWs.emitOpen();
      viewerWs.emitMessage({ type: 'ready', role: 'viewer', selfId: 'v-1', viewerCount: 1 });
      viewerWs.emitMessage({
        type: 'signal',
        from: 'host-1',
        data: { sdp: { type: 'offer', sdp: 'v=0-offer' } },
      });
      viewerPc.ontrack?.({ streams: [], track: remoteTrack });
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
});
