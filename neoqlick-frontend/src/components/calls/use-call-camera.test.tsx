// @vitest-environment happy-dom
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CallCast } from './use-call-camera';

const mocks = vi.hoisted(() => ({ reacquire: vi.fn() }));
vi.mock('@/components/layout/ErrorReporter', () => ({ reportBrowserError: vi.fn() }));
vi.mock('@/lib/relay-media', () => ({
  VIDEO_CONSTRAINTS: {},
  isCoarsePointer: () => false,
  reacquireTrack: mocks.reacquire,
}));

import { useCallCamera } from './use-call-camera';

/** A track the test can end, as an interruption does. */
class FakeTrack extends EventTarget {
  readyState: 'live' | 'ended' = 'live';
  enabled = true;
  stopped = false;
  constructor(
    public kind: 'audio' | 'video',
    private settings: Record<string, unknown> = {},
  ) {
    super();
  }
  stop() {
    this.stopped = true;
    this.readyState = 'ended';
  }
  getSettings() {
    return this.settings;
  }
  interrupt() {
    this.readyState = 'ended';
    this.dispatchEvent(new Event('ended'));
  }
}

class FakeStream {
  constructor(public tracks: FakeTrack[]) {}
  getTracks() {
    return this.tracks;
  }
  getAudioTracks() {
    return this.tracks.filter((track) => track.kind === 'audio');
  }
  getVideoTracks() {
    return this.tracks.filter((track) => track.kind === 'video');
  }
  addTrack(track: FakeTrack) {
    this.tracks.push(track);
  }
  removeTrack(track: FakeTrack) {
    this.tracks = this.tracks.filter((one) => one !== track);
  }
}

type Api = ReturnType<typeof useCallCamera>;

describe('the camera and microphone of a call', () => {
  let host: HTMLDivElement;
  let root: Root;
  let api: Api;
  const cast: CallCast = {
    replaceVideo: vi.fn().mockResolvedValue(undefined),
    replaceAudio: vi.fn().mockResolvedValue(undefined),
    applyOff: vi.fn().mockResolvedValue(undefined),
  };
  let pending: Array<(stream: FakeStream) => void>;
  let opened: FakeTrack[];
  const getUserMedia = vi.fn();

  function Harness() {
    const ref = useRef<CallCast | null>(cast);
    api = useCallCamera({ cast: ref, onCameraAdded: () => undefined });
    return null;
  }

  /** A getUserMedia that waits for the test to give the stream. */
  function slowMedia() {
    getUserMedia.mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.push((stream) => resolve(stream));
        }),
    );
  }
  const grant = (...kinds: Array<'audio' | 'video'>) => {
    const tracks = kinds.map((kind) => new FakeTrack(kind));
    opened.push(...tracks);
    return new FakeStream(tracks);
  };

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    pending = [];
    opened = [];
    mocks.reacquire.mockReset();
    getUserMedia.mockReset().mockImplementation(async () => grant('video', 'audio'));
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia, enumerateDevices: async () => [] },
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });
  const draw = () => act(async () => root.render(<Harness />));

  it('opens once asked, and stays closed after `stop` until it is asked again on purpose', async () => {
    await draw();
    await act(async () => api.open());
    expect(api.status).toBe('ready');
    await act(async () => api.stop());
    expect(api.status).toBe('closed');
    // What a screen does on every render (ask when idle) cannot bring it back by itself.
    await act(async () => api.open());
    expect(api.status).toBe('closed');
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    await act(async () => api.open(true));
    expect(api.status).toBe('ready');
    expect(getUserMedia).toHaveBeenCalledTimes(2);
  });

  it('lets go of what the browser gave after `stop` (the hang-up came first)', async () => {
    slowMedia();
    await draw();
    let opening!: Promise<void>;
    await act(async () => {
      opening = api.open();
    });
    await act(async () => api.stop());
    await act(async () => {
      pending[0]!(grant('video', 'audio'));
      await opening;
    });
    expect(opened.every((track) => track.stopped)).toBe(true);
    expect(api.status).toBe('closed');
  });

  it('stops a camera that came back after the hang-up instead of keeping it', async () => {
    await draw();
    await act(async () => api.open());
    let late!: FakeTrack;
    mocks.reacquire.mockImplementation(async () => {
      late = new FakeTrack('video');
      // The hang-up happens while the browser is still asking.
      api.stop();
      return late;
    });
    await act(async () => api.retryCamera());
    expect(late.stopped).toBe(true);
    expect(api.status).toBe('closed');
  });

  it('stops a microphone chosen after the hang-up', async () => {
    await draw();
    await act(async () => api.open());
    const first = getUserMedia.getMockImplementation()!;
    let late!: FakeTrack;
    getUserMedia.mockImplementation(async () => {
      api.stop();
      const stream = await first();
      late = stream.getAudioTracks()[0]!;
      return stream;
    });
    await act(async () => api.selectMicrophone('other'));
    expect(late.stopped).toBe(true);
    expect(cast.replaceAudio).not.toHaveBeenCalled();
  });

  it('opens the microphone again when an interruption ends it, and puts it in the call', async () => {
    await draw();
    await act(async () => api.open());
    const fresh = new FakeTrack('audio');
    mocks.reacquire.mockResolvedValue(fresh);
    await act(async () => {
      api.source.tracks().find((track) => track.kind === 'audio');
      (opened.find((track) => track.kind === 'audio') as FakeTrack).interrupt();
    });
    expect(mocks.reacquire).toHaveBeenCalledWith('audio', undefined);
    expect(cast.replaceAudio).toHaveBeenCalledWith(fresh);
    expect(api.notice).toBeNull();
  });

  it('says the microphone stopped when it cannot be opened again, and tries again on a tap', async () => {
    await draw();
    await act(async () => api.open());
    mocks.reacquire.mockResolvedValue(null);
    await act(async () => {
      (opened.find((track) => track.kind === 'audio') as FakeTrack).interrupt();
    });
    expect(api.micStopped).toBe(true);
    const fresh = new FakeTrack('audio');
    mocks.reacquire.mockResolvedValue(fresh);
    await act(async () => api.retryMicrophone());
    expect(api.micStopped).toBe(false);
    expect(cast.replaceAudio).toHaveBeenCalledWith(fresh);
  });

  it('never puts a camera of an earlier call into the new one after a stop and a new open', async () => {
    await draw();
    await act(async () => api.open());
    let late!: FakeTrack;
    mocks.reacquire.mockImplementation(async () => {
      late = new FakeTrack('video');
      // Hung up and asked again (a new call on the page) while the old camera was still opening.
      api.stop();
      await api.open(true);
      return late;
    });
    await act(async () => api.retryCamera());
    expect(late.stopped).toBe(true);
    expect(api.source.tracks()).not.toContain(late);
  });

  it('never puts a microphone of an earlier call into the new one after a stop and a new open', async () => {
    await draw();
    await act(async () => api.open());
    const first = getUserMedia.getMockImplementation()!;
    let late!: FakeTrack;
    let once = true;
    getUserMedia.mockImplementation(async () => {
      if (once) {
        once = false;
        api.stop();
        getUserMedia.mockImplementation(first);
        await api.open(true);
        late = new FakeTrack('audio');
        return new FakeStream([late]);
      }
      return first();
    });
    await act(async () => api.selectMicrophone('other'));
    expect(late.stopped).toBe(true);
    expect(api.source.tracks()).not.toContain(late);
  });

  it('brings a camera back as the person had it: one turned off stays off by itself', async () => {
    await draw();
    await act(async () => api.open());
    await act(async () => api.toggleCam());
    expect(api.camOn).toBe(false);
    const fresh = new FakeTrack('video');
    mocks.reacquire.mockResolvedValue(fresh);
    await act(async () => {
      (opened.find((track) => track.kind === 'video') as FakeTrack).interrupt();
    });
    expect(cast.replaceVideo).toHaveBeenCalledWith(fresh);
    expect(api.camOn).toBe(false);
    expect(fresh.enabled).toBe(false);
  });

  it('turns the camera on when the person taps it after it was taken away', async () => {
    await draw();
    await act(async () => api.open());
    await act(async () => api.toggleCam());
    (opened.find((track) => track.kind === 'video') as FakeTrack).readyState = 'ended';
    mocks.reacquire.mockResolvedValue(new FakeTrack('video'));
    await act(async () => api.toggleCam());
    expect(api.camOn).toBe(true);
  });

  it('keeps a muted microphone muted when it comes back by itself', async () => {
    await draw();
    await act(async () => api.open());
    await act(async () => api.toggleMic());
    const fresh = new FakeTrack('audio');
    mocks.reacquire.mockResolvedValue(fresh);
    await act(async () => {
      (opened.find((track) => track.kind === 'audio') as FakeTrack).interrupt();
    });
    expect(api.micOn).toBe(false);
    expect(fresh.enabled).toBe(false);
  });

  it('tells the microphone and the camera apart: one coming back never hides the other', async () => {
    await draw();
    await act(async () => api.open());
    mocks.reacquire.mockImplementation(async (kind: string) =>
      kind === 'audio' ? null : new FakeTrack('video'),
    );
    await act(async () => {
      (opened.find((track) => track.kind === 'audio') as FakeTrack).interrupt();
      (opened.find((track) => track.kind === 'video') as FakeTrack).interrupt();
    });
    expect(api.micStopped).toBe(true);
    // The camera came back; the microphone's notice is still there.
    expect(api.notice).toBeNull();
    expect(api.micStopped).toBe(true);
  });

  it('knows which way the camera faces from the camera itself', async () => {
    getUserMedia.mockImplementation(async () => {
      const video = new FakeTrack('video', { facingMode: 'environment' });
      return new FakeStream([video, new FakeTrack('audio')]);
    });
    await draw();
    await act(async () => api.open());
    expect(api.facing).toBe('environment');
  });
});
