// @vitest-environment happy-dom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Look, LookFailure } from '@/lib/live-looks';
import { useLiveCamera } from './useLiveCamera';

/*
 * The camera's hook with a look: the raw camera is kept apart from what is published. Everything
 * the hook does to a camera is asked of the raw one, and with no look nothing of this exists.
 */
vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('@/components/layout/ErrorReporter', () => ({ reportBrowserError: vi.fn() }));

const looks = vi.hoisted(() => ({
  supported: true,
  asked: 0,
  stored: 'NONE' as string,
  fail: null as ((why: LookFailure) => void) | null,
  made: [] as unknown[],
  create: vi.fn(),
  store: vi.fn(),
}));
vi.mock('@/lib/live-looks', () => ({
  looksSupported: () => {
    looks.asked += 1;
    return looks.supported;
  },
  readStoredLook: () => looks.stored,
  storeLook: (look: string) => looks.store(look),
  createLookPipeline: (raw: MediaStreamTrack, look: Look, onFail: (why: LookFailure) => void) =>
    looks.create(raw, look, onFail),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeTrack {
  readyState = 'live';
  enabled = true;
  listeners = new Map<string, () => void>();
  stop = vi.fn(() => {
    this.readyState = 'ended';
  });
  constructor(
    public kind: 'video' | 'audio',
    public name: string,
    private device = 'cam',
  ) {}
  addEventListener(name: string, fn: () => void) {
    this.listeners.set(name, fn);
  }
  removeEventListener(name: string) {
    this.listeners.delete(name);
  }
  getSettings() {
    return { deviceId: this.device };
  }
  end() {
    this.readyState = 'ended';
    this.listeners.get('ended')?.();
  }
}
class FakeStream {
  constructor(public tracks: FakeTrack[]) {}
  getTracks = () => [...this.tracks];
  getVideoTracks = () => this.tracks.filter((t) => t.kind === 'video');
  getAudioTracks = () => this.tracks.filter((t) => t.kind === 'audio');
  addTrack = (t: FakeTrack) => void this.tracks.push(t);
  removeTrack = (t: FakeTrack) => void (this.tracks = this.tracks.filter((x) => x !== t));
}

let raw: FakeTrack;
let audio: FakeTrack;
const gum = vi.fn();
let pipelines: ReturnType<typeof makePipeline>[];

function makePipeline(source: FakeTrack, look: Look, onFail: (why: LookFailure) => void) {
  const output = new FakeTrack('video', `output-${pipelines.length}`);
  return {
    output,
    source,
    look,
    onFail,
    setLook: vi.fn((next: Look) => void (pipelines.at(-1)!.look = next)),
    setSource: vi.fn(),
    setPaused: vi.fn(),
    dispose: vi.fn(() => output.stop()),
  };
}

type Cast = { replaceVideo: ReturnType<typeof vi.fn>; applyOff: ReturnType<typeof vi.fn> };
let cast: Cast;
let inFlight = 0;
let overlapped = false;
let slowReplace = false;
const gates: (() => void)[] = [];

let camera: ReturnType<typeof useLiveCamera>;
const errors: (string | null)[] = [];
let root: Root;
let host: HTMLElement;

function Harness({ enabled = true }: { enabled?: boolean }) {
  const cam = useLiveCamera({
    enabled,
    cast: () => cast as never,
    onError: (message) => errors.push(message),
  });
  useEffect(() => {
    camera = cam;
  });
  // oxlint-disable-next-line react/refs -- a callback ref given by the hook, not a ref object
  return <video ref={cam.bindVideo} muted />;
}
const video = () => host.querySelector('video') as unknown as { srcObject: FakeStream | null };
const published = () => camera.mediaRef.current as unknown as FakeStream;
const flush = () => act(async () => {});
const open = async () => {
  await act(async () => root.render(<Harness />));
  await flush();
};
const choose = (look: Look) =>
  act(async () => {
    camera.setLook(look);
  });
const hidden = (value: boolean) =>
  act(async () => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => (value ? 'hidden' : 'visible'),
    });
    document.dispatchEvent(new Event('visibilitychange'));
  });

beforeEach(() => {
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
    configurable: true,
    writable: true,
    value: null,
  });
  Object.defineProperty(HTMLMediaElement.prototype, 'play', {
    configurable: true,
    value: vi.fn().mockResolvedValue(undefined),
  });
  looks.supported = true;
  looks.asked = 0;
  looks.stored = 'NONE';
  looks.store.mockReset();
  pipelines = [];
  looks.create.mockReset().mockImplementation(async (source: FakeTrack, look: Look, onFail) => {
    const made = makePipeline(source, look, onFail);
    pipelines.push(made);
    return made;
  });
  raw = new FakeTrack('video', 'raw');
  audio = new FakeTrack('audio', 'mic');
  gum
    .mockReset()
    .mockImplementation(async (constraints: { audio?: unknown }) =>
      constraints.audio
        ? new FakeStream([raw, audio])
        : new FakeStream([new FakeTrack('video', 'rear', 'rear')]),
    );
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: gum },
  });
  inFlight = 0;
  overlapped = false;
  slowReplace = false;
  gates.length = 0;
  errors.length = 0;
  cast = {
    replaceVideo: vi.fn(async () => {
      inFlight += 1;
      if (inFlight > 1) overlapped = true;
      if (slowReplace) await new Promise<void>((resolve) => gates.push(resolve));
      inFlight -= 1;
    }),
    applyOff: vi.fn(async () => {}),
  };
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('with no look', () => {
  it('is as it was: no pipeline, the raw track published and shown, nothing replaced', async () => {
    await open();
    expect(looks.create).not.toHaveBeenCalled();
    expect(published().getVideoTracks()).toEqual([raw]);
    expect(video().srcObject).toBe(published());
    expect(cast.replaceVideo).not.toHaveBeenCalled();
    expect(camera.look).toBe('NONE');
  });

  it('flips as it did: the new camera is published, the old one stopped', async () => {
    await open();
    const rear = new FakeTrack('video', 'rear', 'rear');
    gum.mockResolvedValueOnce(new FakeStream([rear]));
    await act(async () => camera.flip());
    expect(cast.replaceVideo).toHaveBeenCalledExactlyOnceWith(rear);
    expect(published().getVideoTracks()).toEqual([rear]);
    expect(raw.stop).toHaveBeenCalledTimes(1);
    expect(looks.create).not.toHaveBeenCalled();
  });

  it('turns off both light and picture on the camera off, and stops the camera on leaving', async () => {
    await open();
    await act(async () => camera.toggleCam());
    expect(raw.enabled).toBe(false);
    await act(async () => root.unmount());
    expect(raw.stop).toHaveBeenCalled();
    expect(audio.stop).toHaveBeenCalled();
    root = createRoot(host);
  });
});

describe('Looks are not offered where they cannot be made', () => {
  it('says nothing and does nothing', async () => {
    looks.supported = false;
    await open();
    expect(camera.looksAvailable).toBe(false);
    await choose('WARM');
    expect(looks.create).not.toHaveBeenCalled();
    expect(camera.look).toBe('NONE');
  });
});

describe('a look', () => {
  it('publishes the output once, keeps the raw camera apart and shows the output in the preview', async () => {
    await open();
    await choose('WARM');
    expect(looks.create).toHaveBeenCalledExactlyOnceWith(raw, 'WARM', expect.any(Function));
    const output = pipelines[0]!.output;
    expect(cast.replaceVideo).toHaveBeenCalledExactlyOnceWith(output);
    expect(published().getVideoTracks()).toEqual([output]);
    expect(video().srcObject).toBe(published());
    expect(raw.stop).not.toHaveBeenCalled();
    expect(camera.look).toBe('WARM');
    expect(looks.store).toHaveBeenLastCalledWith('WARM');
  });

  it('changes from one look to another without touching the broadcast', async () => {
    await open();
    await choose('WARM');
    cast.replaceVideo.mockClear();
    await choose('NOIR');
    expect(pipelines[0]!.setLook).toHaveBeenLastCalledWith('NOIR');
    expect(looks.create).toHaveBeenCalledTimes(1);
    expect(cast.replaceVideo).not.toHaveBeenCalled();
  });

  it('goes back to None with the raw camera, and frees the pipeline', async () => {
    await open();
    await choose('WARM');
    await choose('NONE');
    expect(cast.replaceVideo).toHaveBeenLastCalledWith(raw);
    expect(published().getVideoTracks()).toEqual([raw]);
    expect(pipelines[0]!.dispose).toHaveBeenCalled();
    expect(raw.stop).not.toHaveBeenCalled();
    expect(looks.store).toHaveBeenLastCalledWith('NONE');
  });

  it('a flip swaps the camera inside and does not touch the broadcast', async () => {
    await open();
    await choose('WARM');
    cast.replaceVideo.mockClear();
    const rear = new FakeTrack('video', 'rear', 'rear');
    gum.mockResolvedValueOnce(new FakeStream([rear]));
    await act(async () => camera.flip());
    expect(pipelines[0]!.setSource).toHaveBeenCalledWith(rear);
    expect(cast.replaceVideo).not.toHaveBeenCalled();
    expect(published().getVideoTracks()).toEqual([pipelines[0]!.output]);
    expect(raw.stop).toHaveBeenCalled();
    expect(rear.stop).not.toHaveBeenCalled();
    expect(camera.facingMode).toBe('environment');
  });

  it('a flip on a phone with one camera at a time stops the real camera, not only the output', async () => {
    await open();
    await choose('WARM');
    const busy = Object.assign(new Error('busy'), { name: 'NotReadableError' });
    const rear = new FakeTrack('video', 'rear', 'rear');
    let stoppedBeforeRetry = false;
    gum.mockRejectedValueOnce(busy).mockImplementationOnce(async () => {
      stoppedBeforeRetry = raw.stop.mock.calls.length === 1;
      return new FakeStream([rear]);
    });
    await act(async () => camera.flip());
    // The second camera could only start because the first was let go of: the real one.
    expect(stoppedBeforeRetry).toBe(true);
    expect(raw.stop).toHaveBeenCalledTimes(1);
    expect(pipelines[0]!.setSource).toHaveBeenCalledWith(rear);
    // The output is the pipeline's and never comes back: it was not stopped, and it is what is live.
    expect(pipelines[0]!.output.stop).not.toHaveBeenCalled();
    expect(pipelines[0]!.output.readyState).toBe('live');
    expect(published().getVideoTracks()).toEqual([pipelines[0]!.output]);
  });

  it('the camera opened again upright (before going live, with a remembered look) lets go of the real camera only', async () => {
    looks.stored = 'VIVID';
    await open();
    const picture = video() as unknown as Record<string, unknown>;
    Object.defineProperty(picture, 'videoWidth', { configurable: true, value: 1280 });
    Object.defineProperty(picture, 'videoHeight', { configurable: true, value: 720 });
    Object.assign(window, { innerWidth: 400, innerHeight: 800 });
    const upright = new FakeTrack('video', 'upright');
    gum.mockResolvedValueOnce(new FakeStream([upright]));
    await act(async () => {
      camera.keepUpright();
      await new Promise((resolve) => setTimeout(resolve, 700));
    });
    await flush();
    expect(raw.stop).toHaveBeenCalled();
    expect(pipelines[0]!.output.stop).not.toHaveBeenCalled();
    expect(pipelines[0]!.setSource).toHaveBeenCalledWith(upright);
    expect(published().getVideoTracks()).toEqual([pipelines[0]!.output]);
  });

  it('a camera that ends turns the camera off on the page, and a reopen goes into the pipeline', async () => {
    await open();
    await choose('WARM');
    await act(async () => raw.end());
    expect(camera.camOff).toBe(true);
    expect(pipelines[0]!.output.enabled).toBe(false);
    const again = new FakeTrack('video', 'again');
    gum.mockResolvedValueOnce(new FakeStream([again]));
    await act(async () => camera.toggleCam());
    expect(pipelines[0]!.setSource).toHaveBeenCalledWith(again);
    expect(camera.camOff).toBe(false);
    expect(again.enabled).toBe(true);
  });

  it('camera off turns off the raw camera and the output, and on turns both back', async () => {
    await open();
    await choose('WARM');
    await act(async () => camera.toggleCam());
    expect(raw.enabled).toBe(false);
    expect(pipelines[0]!.output.enabled).toBe(false);
    await act(async () => camera.toggleCam());
    expect(raw.enabled).toBe(true);
    expect(pipelines[0]!.output.enabled).toBe(true);
  });

  it('leaving turns the real camera off, the output and the microphone too', async () => {
    await open();
    await choose('WARM');
    await act(async () => root.unmount());
    expect(raw.stop).toHaveBeenCalled();
    expect(audio.stop).toHaveBeenCalled();
    expect(pipelines[0]!.dispose).toHaveBeenCalled();
    expect(pipelines[0]!.output.stop).toHaveBeenCalled();
    root = createRoot(host);
  });

  it('restores the look of last time when the camera opens, and shows it before anybody goes live', async () => {
    looks.stored = 'VIVID';
    await open();
    expect(looks.create).toHaveBeenCalledExactlyOnceWith(raw, 'VIVID', expect.any(Function));
    expect(published().getVideoTracks()).toEqual([pipelines[0]!.output]);
    expect(camera.look).toBe('VIVID');
  });
});

describe('a camera that waits its turn, and a broadcast that does not answer', () => {
  it('a flip’s new camera that waits behind another change is stopped when the screen goes', async () => {
    await open();
    slowReplace = true;
    await act(async () => camera.setLook('WARM'));
    const rear = new FakeTrack('video', 'rear', 'rear');
    gum.mockResolvedValueOnce(new FakeStream([rear]));
    await act(async () => {
      void camera.flip();
    });
    await flush();
    // The look's change still waits for the broadcast: the new camera is queued behind it.
    expect(rear.readyState).toBe('live');
    await act(async () => root.unmount());
    expect(rear.stop).toHaveBeenCalled();
    root = createRoot(host);
  });

  it('a change the broadcast never answers lets the next one go after about 5 seconds', async () => {
    vi.useFakeTimers();
    try {
      await open();
      cast.replaceVideo.mockImplementationOnce(() => new Promise<void>(() => undefined));
      await act(async () => camera.setLook('WARM'));
      await act(async () => camera.setLook('NONE'));
      expect(published().getVideoTracks()).toEqual([pipelines[0]!.output]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5100);
      });
      expect(cast.replaceVideo).toHaveBeenLastCalledWith(raw);
      expect(published().getVideoTracks()).toEqual([raw]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a screen that went while the broadcast answered is left alone', async () => {
    await open();
    slowReplace = true;
    await act(async () => camera.setLook('WARM'));
    await act(async () => camera.stop());
    expect(video().srcObject).toBeNull();
    await act(async () => {
      gates.splice(0).forEach((openGate) => openGate());
    });
    await flush();
    expect(video().srcObject).toBeNull();
  });
});

describe('what a failed or interrupted look leaves', () => {
  it('a look that could not be made while the page was hidden stays asked for', async () => {
    await open();
    let reject!: (error: Error) => void;
    looks.create.mockImplementationOnce(
      () => new Promise((_resolve, no: (error: Error) => void) => void (reject = no)),
    );
    await choose('WARM');
    await hidden(true);
    await act(async () => reject(new Error('no graphics')));
    await flush();
    expect(camera.look).toBe('WARM');
    expect(looks.store).not.toHaveBeenCalledWith('NONE');
    await hidden(false);
    expect(looks.create).toHaveBeenCalledTimes(2);
    expect(published().getVideoTracks()).toEqual([pipelines[0]!.output]);
  });

  it('a look that could not be made because the camera went is not forgotten', async () => {
    looks.stored = 'NOIR';
    let reject!: (error: Error) => void;
    looks.create.mockImplementationOnce(
      () => new Promise((_resolve, no: (error: Error) => void) => void (reject = no)),
    );
    await open();
    raw.readyState = 'ended';
    await act(async () => reject(new Error('The camera gave no picture')));
    await flush();
    expect(looks.store).not.toHaveBeenCalledWith('NONE');
    expect(camera.look).toBe('NOIR');
  });

  it('the old camera that ends while a flip changes it does not turn the camera off', async () => {
    await open();
    await choose('WARM');
    let open2!: (stream: FakeStream) => void;
    gum.mockImplementationOnce(() => new Promise<FakeStream>((resolve) => void (open2 = resolve)));
    await act(async () => {
      void camera.flip();
    });
    await act(async () => raw.end());
    expect(camera.camOff).toBe(false);
    const rear = new FakeTrack('video', 'rear', 'rear');
    await act(async () => open2(new FakeStream([rear])));
    await flush();
    expect(camera.camOff).toBe(false);
    expect(pipelines[0]!.setSource).toHaveBeenCalledWith(rear);
  });

  it('a new camera that was already gone when the flip ends turns the camera off', async () => {
    await open();
    await choose('WARM');
    const rear = new FakeTrack('video', 'rear', 'rear');
    let open2!: (stream: FakeStream) => void;
    gum.mockImplementationOnce(() => new Promise<FakeStream>((resolve) => void (open2 = resolve)));
    await act(async () => {
      void camera.flip();
    });
    // It ended before the page listened to it: the end of the flip looks, and says it.
    rear.readyState = 'ended';
    await act(async () => open2(new FakeStream([rear])));
    await flush();
    expect(camera.camOff).toBe(true);
  });
});

describe('work of a screen that went', () => {
  it('a creation of the old screen that fails late touches nothing of the new one', async () => {
    await open();
    let failOld!: (error: Error) => void;
    looks.create.mockImplementationOnce(
      () => new Promise((_resolve, no: (error: Error) => void) => void (failOld = no)),
    );
    await choose('WARM');
    // The screen goes with the creation pending, and opens again.
    await act(async () => root.render(<Harness enabled={false} />));
    const raw2 = new FakeTrack('video', 'raw2');
    gum.mockImplementationOnce(async () => new FakeStream([raw2, new FakeTrack('audio', 'mic2')]));
    cast.replaceVideo.mockClear();
    await act(async () => root.render(<Harness enabled />));
    await flush();
    await act(async () => failOld(new Error('late')));
    await flush();
    // The old one's failure published nothing into the new broadcast.
    expect(cast.replaceVideo).not.toHaveBeenCalled();
    expect(published().getVideoTracks()).toEqual([raw2]);
    // The new screen asks for a look: one pipeline, its output published.
    await choose('NOIR');
    expect(pipelines).toHaveLength(1);
    expect(published().getVideoTracks()).toEqual([pipelines[0]!.output]);
    expect(pipelines[0]!.dispose).not.toHaveBeenCalled();
    expect(cast.replaceVideo.mock.calls.every(([sent]) => sent === pipelines[0]!.output)).toBe(
      true,
    );
    expect(camera.look).toBe('NOIR');
  });

  it('a failure notice of a pipeline of the old screen does nothing to the new one', async () => {
    await open();
    await choose('WARM');
    const oldNotice = pipelines[0]!.onFail;
    await act(async () => root.render(<Harness enabled={false} />));
    gum.mockImplementationOnce(
      async () => new FakeStream([new FakeTrack('video', 'raw2'), new FakeTrack('audio', 'mic2')]),
    );
    looks.stored = 'NOIR';
    await act(async () => root.render(<Harness enabled />));
    await flush();
    await act(async () => oldNotice('slow'));
    await flush();
    expect(camera.look).toBe('NOIR');
    expect(published().getVideoTracks()).toEqual([pipelines[1]!.output]);
  });
});

describe('asking the browser', () => {
  it('is done when the camera opens, not on a page that never opens one', async () => {
    await act(async () => root.render(<Harness enabled={false} />));
    await flush();
    expect(looks.asked).toBe(0);
    expect(camera.looksAvailable).toBe(false);
    await act(async () => root.render(<Harness enabled />));
    await flush();
    expect(looks.asked).toBeGreaterThan(0);
    expect(camera.looksAvailable).toBe(true);
  });
});

describe('the page hidden', () => {
  it('publishes the raw camera, and the output again on return', async () => {
    await open();
    await choose('WARM');
    cast.replaceVideo.mockClear();
    await hidden(true);
    expect(cast.replaceVideo).toHaveBeenLastCalledWith(raw);
    expect(published().getVideoTracks()).toEqual([raw]);
    expect(pipelines[0]!.setPaused).toHaveBeenLastCalledWith(true);
    await hidden(false);
    expect(cast.replaceVideo).toHaveBeenLastCalledWith(pipelines[0]!.output);
    expect(published().getVideoTracks()).toEqual([pipelines[0]!.output]);
    expect(looks.create).toHaveBeenCalledTimes(1);
  });

  it('a flip while hidden goes to the raw broadcast, and the output has it for the return', async () => {
    await open();
    await choose('WARM');
    await hidden(true);
    const rear = new FakeTrack('video', 'rear', 'rear');
    gum.mockResolvedValueOnce(new FakeStream([rear]));
    await act(async () => camera.flip());
    expect(cast.replaceVideo).toHaveBeenLastCalledWith(rear);
    expect(pipelines[0]!.setSource).toHaveBeenCalledWith(rear);
    await hidden(false);
    expect(published().getVideoTracks()).toEqual([pipelines[0]!.output]);
  });
});

describe('the fall back', () => {
  it.each(['slow', 'lost'] as const)(
    'on "%s" goes back to the raw camera, sets None and says nothing',
    async (why) => {
      await open();
      await choose('NOIR');
      errors.length = 0;
      await act(async () => pipelines[0]!.onFail(why));
      await flush();
      expect(published().getVideoTracks()).toEqual([raw]);
      expect(cast.replaceVideo).toHaveBeenLastCalledWith(raw);
      expect(camera.look).toBe('NONE');
      expect(pipelines[0]!.dispose).toHaveBeenCalled();
      expect(errors).toEqual([]);
      expect(looks.store).toHaveBeenLastCalledWith('NONE');
      // The host can pick a look again.
      await choose('WARM');
      expect(looks.create).toHaveBeenCalledTimes(2);
      expect(published().getVideoTracks()).toEqual([pipelines[1]!.output]);
    },
  );

  it('a pipeline that cannot start leaves the raw camera, and says nothing', async () => {
    await open();
    looks.create.mockRejectedValueOnce(new Error('no graphics'));
    await choose('WARM');
    expect(published().getVideoTracks()).toEqual([raw]);
    expect(camera.look).toBe('NONE');
    expect(errors).toEqual([]);
  });
});

describe('what is published never crosses', () => {
  beforeEach(() => {
    slowReplace = true;
  });
  const release = async () => {
    for (let i = 0; i < 12; i += 1) {
      await act(async () => {
        gates.splice(0).forEach((open) => open());
      });
    }
  };

  it('two quick changes end in the second: a look and then None', async () => {
    await open();
    await act(async () => {
      camera.setLook('WARM');
      camera.setLook('NONE');
    });
    await release();
    expect(overlapped).toBe(false);
    expect(published().getVideoTracks()).toEqual([raw]);
    expect(camera.look).toBe('NONE');
    expect(pipelines.every((p) => p.dispose.mock.calls.length > 0)).toBe(true);
  });

  it('two looks and then a third end in the third, with one pipeline', async () => {
    await open();
    await act(async () => {
      camera.setLook('WARM');
      camera.setLook('COOL');
      camera.setLook('FADE');
    });
    await release();
    expect(overlapped).toBe(false);
    expect(looks.create).toHaveBeenCalledTimes(1);
    expect(pipelines[0]!.look).toBe('FADE');
    expect(published().getVideoTracks()).toEqual([pipelines[0]!.output]);
  });

  it('a look and a flip end with the new camera in the pipeline and the output published', async () => {
    await open();
    const rear = new FakeTrack('video', 'rear', 'rear');
    gum.mockResolvedValueOnce(new FakeStream([rear]));
    await act(async () => {
      camera.setLook('WARM');
      void camera.flip();
    });
    await release();
    expect(overlapped).toBe(false);
    expect(pipelines.at(-1)!.setSource).toHaveBeenCalledWith(rear);
    expect(published().getVideoTracks()).toEqual([pipelines.at(-1)!.output]);
  });

  it('a look and the page hidden end in the raw camera, and the look returns with the page', async () => {
    await open();
    await act(async () => camera.setLook('WARM'));
    await hidden(true);
    await release();
    expect(overlapped).toBe(false);
    expect(published().getVideoTracks()).toEqual([raw]);
    await hidden(false);
    await release();
    expect(published().getVideoTracks()).toEqual([pipelines[0]!.output]);
  });
});
