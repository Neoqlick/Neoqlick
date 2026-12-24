// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { filterColour, RECIPES } from '@/lib/flash-composer/filters';
import {
  createLookPipeline,
  LOOK_FPS,
  LOOKS,
  lookColour,
  looksSupported,
  lookUniforms,
  outputSize,
  readStoredLook,
  resetLooksProbe,
  storeLook,
  type Look,
} from './live-looks';

const SAMPLES: readonly (readonly [number, number, number])[] = [
  [0, 0, 0],
  [255, 255, 255],
  [128, 128, 128],
  [64, 64, 64],
  [200, 200, 200],
  [255, 0, 0],
  [0, 255, 0],
  [0, 0, 255],
  [220, 160, 120],
  [30, 90, 200],
  [90, 140, 60],
];
const GREYS = SAMPLES.filter(([r, g, b]) => r === g && g === b);
const gap = (a: number[], b: number[]) => Math.max(...a.map((v, i) => Math.abs(v - b[i]!)));

describe('the shader’s matrix against the Flash’s own recipe', () => {
  it('reads the six looks from the Flash’s data: none is a number of this file', () => {
    expect(LOOKS).toEqual(['NONE', ...Object.keys(RECIPES).filter((name) => name !== 'NONE')]);
    expect(lookUniforms('NONE')).toEqual({
      grey: false,
      matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    });
    // The matrix is the recipe: WARM's red gain and blue gain on the diagonal.
    const warm = lookUniforms('WARM');
    expect(warm.matrix[0]).toBeCloseTo(RECIPES.WARM.recomb![0]![0]!);
    expect(warm.matrix[10]).toBeCloseTo(RECIPES.WARM.recomb![2]![2]!);
    expect(lookUniforms('NOIR').grey).toBe(true);
    expect(lookUniforms('FADE').matrix[12]).toBeCloseTo(34 / 255);
  });

  it.each(['NONE', 'WARM', 'COOL', 'MONO', 'NOIR'] as Look[])(
    '%s gives the Flash’s colour on every sample, within one level',
    (look) => {
      for (const sample of SAMPLES) {
        expect(
          gap(lookColour(look, ...sample), filterColour(look, ...sample)),
          `${look} ${sample}`,
        ).toBeLessThanOrEqual(1);
      }
    },
  );

  it.each(['FADE', 'VIVID'] as Look[])(
    '%s is exact on greys and close on colours (saturation on luma, not in LCh)',
    (look) => {
      for (const sample of GREYS) {
        expect(
          gap(lookColour(look, ...sample), filterColour(look, ...sample)),
          `${look} ${sample}`,
        ).toBeLessThanOrEqual(1);
      }
      // Skin and sky and leaves: within 20 levels. The pure primaries are where the two differ.
      for (const sample of [
        [220, 160, 120],
        [30, 90, 200],
        [90, 140, 60],
      ] as const) {
        expect(
          gap(
            lookColour(look, sample[0], sample[1], sample[2]),
            filterColour(look, sample[0], sample[1], sample[2]),
          ),
          `${look} ${sample}`,
        ).toBeLessThanOrEqual(20);
      }
      // The same direction as the Flash's: FADE pulls colours together, VIVID pushes them apart.
      const spread = (c: number[]) => Math.max(...c) - Math.min(...c);
      const base = [220, 160, 120] as const;
      const after = spread(lookColour(look, ...base));
      expect(look === 'FADE' ? after < spread([...base]) : after > spread([...base])).toBe(true);
    },
  );

  it('does the grey step in linear light: a blue does not turn almost black', () => {
    const [grey] = lookColour('MONO', 0, 0, 255);
    expect(grey).toBe(filterColour('MONO', 0, 0, 255)[0]);
    expect(grey).toBeGreaterThan(60);
  });
});

describe('the size of the output', () => {
  it('is the camera’s own, and never larger than 720x1280', () => {
    expect(outputSize(720, 1280)).toEqual({ width: 720, height: 1280 });
    expect(outputSize(480, 640)).toEqual({ width: 480, height: 640 });
    expect(outputSize(1280, 720)).toEqual({ width: 1280, height: 720 });
    expect(outputSize(1080, 1920)).toEqual({ width: 720, height: 1280 });
  });
});

describe('what the person chose last', () => {
  afterEach(() => window.localStorage.clear());
  it('is kept in this browser, and None forgets it', () => {
    expect(readStoredLook()).toBe('NONE');
    storeLook('NOIR');
    expect(readStoredLook()).toBe('NOIR');
    window.localStorage.setItem('neoqlick.live.look', 'SEPIA');
    expect(readStoredLook()).toBe('NONE');
    storeLook('NONE');
    expect(window.localStorage.getItem('neoqlick.live.look')).toBeNull();
  });
});

// ---- A fake canvas, a fake graphics context and a fake camera: there is no WebGL here. ----

type FakeFrame = (now: number, meta: { presentedFrames?: number }) => void;
type Fake = {
  gl: Record<string, ReturnType<typeof vi.fn>>;
  canvas: ReturnType<typeof makeCanvas>;
  video: ReturnType<typeof makeVideo>;
  output: { stop: ReturnType<typeof vi.fn>; kind: string };
};

function makeGl() {
  const calls: Record<string, ReturnType<typeof vi.fn>> = {};
  const gl = new Proxy({} as Record<string, unknown>, {
    get(_target, key: string) {
      if (key === 'getShaderParameter' || key === 'getProgramParameter') return () => true;
      if (key === 'getExtension') return () => ({ loseContext: (calls.loseContext ??= vi.fn()) });
      if (key === 'createShader' || key === 'createProgram' || key === 'createTexture') {
        return () => ({});
      }
      if (key === 'getUniformLocation') return (_p: unknown, name: string) => ({ name });
      if (/^[A-Z0-9_]+$/.test(key)) return 1;
      return (calls[key] ??= vi.fn());
    },
  });
  return { gl: gl as unknown as WebGL2RenderingContext, calls };
}

function makeCanvas(gl: unknown, output: Fake['output']) {
  const listeners = new Map<string, (event: Event) => void>();
  return {
    width: 300,
    height: 150,
    getContext: vi.fn(() => gl),
    captureStream: vi.fn((_fps?: number) => ({
      getVideoTracks: () => [output],
      getTracks: () => [output],
    })),
    addEventListener: (name: string, fn: (event: Event) => void) => listeners.set(name, fn),
    removeEventListener: (name: string) => listeners.delete(name),
    fire: (name: string) => listeners.get(name)?.({ preventDefault: vi.fn() } as unknown as Event),
  };
}

function makeVideo(withCallback: boolean, make: () => HTMLVideoElement) {
  // A real element, as the pipeline puts it in the page; its picture is what the test says.
  const element = make();
  const state = Object.assign(element, {
    frame: undefined as FakeFrame | undefined,
    cancelled: [] as number[],
    play: vi.fn().mockResolvedValue(undefined),
  });
  for (const [key, value] of Object.entries({
    videoWidth: 720,
    videoHeight: 1280,
    readyState: 4,
  })) {
    Object.defineProperty(element, key, { value, writable: true, configurable: true });
  }
  Object.defineProperty(element, 'srcObject', { value: null, writable: true, configurable: true });
  if (withCallback) {
    Object.assign(state, {
      requestVideoFrameCallback: vi.fn((cb: FakeFrame) => {
        state.frame = cb;
        return 7;
      }),
      cancelVideoFrameCallback: vi.fn((handle: number) => state.cancelled.push(handle)),
    });
  }
  return state as typeof state & {
    videoWidth: number;
    videoHeight: number;
    readyState: number;
    srcObject: unknown;
  };
}

let fake: Fake;
let failures: string[];
const track = (kind = 'video') =>
  ({
    kind,
    stop: vi.fn(),
    readyState: 'live',
    enabled: true,
    muted: false,
  }) as unknown as MediaStreamTrack;

function install(withCallback = true) {
  const { gl, calls } = makeGl();
  const output = { stop: vi.fn(), kind: 'video' };
  const canvas = makeCanvas(gl, output);
  const real = document.createElement.bind(document);
  const video = makeVideo(withCallback, () => real('video'));
  fake = { gl: calls, canvas, video, output };
  vi.spyOn(document, 'createElement').mockImplementation(((name: string) => {
    if (name === 'canvas') return canvas;
    if (name === 'video') return video;
    return real(name);
  }) as typeof document.createElement);
  vi.stubGlobal(
    'MediaStream',
    class {
      constructor(public tracks: MediaStreamTrack[]) {}
    },
  );
}

/** A video that presents `fps` frames a second for `seconds` seconds, as the browser would call back. */
async function run(seconds: number, fps: number, startAt = 0) {
  const step = 1000 / fps;
  let presented = 0;
  for (let at = 0; at < seconds * 1000; at += step) {
    presented += 1;
    fake.video.frame?.(startAt + at, { presentedFrames: presented });
    await vi.advanceTimersByTimeAsync(step);
  }
}
const draws = () => fake.gl.drawArrays?.mock.calls.length ?? 0;

beforeEach(() => {
  vi.useFakeTimers();
  failures = [];
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const start = (look: Look = 'WARM') =>
  createLookPipeline(track(), look, (why) => failures.push(why));

describe('the pipeline', () => {
  it('draws the first picture at the camera’s size and gives the canvas’s own track at 24 a second', async () => {
    install();
    const pipeline = await start();
    expect(fake.canvas.width).toBe(720);
    expect(fake.canvas.height).toBe(1280);
    expect(fake.canvas.captureStream).toHaveBeenCalledWith(LOOK_FPS);
    expect(pipeline.output).toBe(fake.output);
    expect(draws()).toBe(1);
    // All on the GPU: the picture goes up as a texture, nothing is read back.
    expect(fake.gl.texImage2D).toHaveBeenCalled();
    expect(fake.gl.readPixels).toBeUndefined();
    pipeline.dispose();
  });

  it('never makes the picture larger than 720x1280, and follows the phone when it turns', async () => {
    install();
    fake.video.videoWidth = 1080;
    fake.video.videoHeight = 1920;
    const pipeline = await start();
    expect([fake.canvas.width, fake.canvas.height]).toEqual([720, 1280]);
    fake.video.videoWidth = 1280;
    fake.video.videoHeight = 720;
    fake.video.frame?.(1000, { presentedFrames: 5 });
    expect([fake.canvas.width, fake.canvas.height]).toEqual([1280, 720]);
    pipeline.dispose();
  });

  it('draws at most 24 frames a second from a camera of 60', async () => {
    install();
    const pipeline = await start();
    const before = draws();
    await run(2, 60);
    expect(draws() - before).toBeLessThanOrEqual(2 * LOOK_FPS + 1);
    expect(draws() - before).toBeGreaterThan(2 * 18);
    expect(failures).toEqual([]);
    pipeline.dispose();
  });

  it.each([15, 20, 24, 25, 30, 60])(
    'draws a camera of %i a second at its own pace, up to 24, with jitter, and never falls back',
    async (fps) => {
      install();
      const pipeline = await start();
      const before = draws();
      const step = 1000 / fps;
      let presented = 0;
      let seed = 7;
      const jitter = () => {
        seed = (seed * 16807) % 2147483647;
        return ((seed / 2147483647) * 2 - 1) * Math.min(5, step / 4);
      };
      for (let at = 0; at < 10_000; at += step) {
        presented += 1;
        fake.video.frame?.(at + jitter(), { presentedFrames: presented });
        await vi.advanceTimersByTimeAsync(step);
      }
      const perSecond = (draws() - before) / 10;
      expect(perSecond).toBeGreaterThanOrEqual(Math.min(fps, LOOK_FPS) - 2);
      expect(perSecond).toBeLessThanOrEqual(Math.min(fps, LOOK_FPS) + 1);
      expect(failures).toEqual([]);
      pipeline.dispose();
    },
  );

  it('measures a slow phone by the time that really passed, not by the ticks of a busy thread', async () => {
    install();
    // A busy thread: the second of the timer is two seconds of the clock, with 48 frames due.
    const real = performance.now.bind(performance);
    vi.spyOn(performance, 'now').mockImplementation(() => real() * 2);
    const pipeline = await start();
    let presented = 0;
    for (let round = 0; round < 4; round += 1) {
      for (let i = 0; i < 48; i += 1) {
        presented += 1;
        fake.video.readyState = i % 5 < 3 ? 4 : 1;
        fake.video.frame?.(round * 2000 + i * (1000 / 24), { presentedFrames: presented });
      }
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(failures).toEqual(['slow']);
    pipeline.dispose();
  });

  it('plays the camera in the page, one pixel and out of the accessibility tree, and removes it at the end', async () => {
    install();
    const pipeline = await start();
    expect(document.body.contains(fake.video)).toBe(true);
    expect(fake.video.getAttribute('aria-hidden')).toBe('true');
    expect(fake.video.style.width).toBe('1px');
    expect(fake.video.style.height).toBe('1px');
    expect(fake.video.style.pointerEvents).toBe('none');
    pipeline.dispose();
    expect(document.body.contains(fake.video)).toBe(false);
  });

  it('plays again and asks for the next frame again when the page comes back and when the camera changes', async () => {
    install();
    const pipeline = await start();
    const plays = fake.video.play.mock.calls.length;
    const requests = (fake.video.requestVideoFrameCallback as ReturnType<typeof vi.fn>).mock.calls
      .length;
    pipeline.setPaused(true);
    pipeline.setPaused(false);
    expect(fake.video.play.mock.calls.length).toBe(plays + 1);
    expect(
      (fake.video.requestVideoFrameCallback as ReturnType<typeof vi.fn>).mock.calls.length,
    ).toBe(requests + 1);
    // The request that may be lost is cancelled, so two never run side by side.
    expect(fake.video.cancelled).toEqual([7]);
    pipeline.setSource(track());
    expect(fake.video.play.mock.calls.length).toBe(plays + 2);
    expect(fake.video.cancelled).toEqual([7, 7]);
    pipeline.dispose();
  });

  it('falls back when a live camera gives no frame for 3 seconds with the page showing, and not before', async () => {
    install();
    const pipeline = await start();
    await vi.advanceTimersByTimeAsync(2000);
    expect(failures).toEqual([]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(failures).toEqual(['stalled']);
    pipeline.dispose();
  });

  it('does not call a camera stalled when it ended, is off, is muted or the page is hidden', async () => {
    for (const change of ['ended', 'off', 'muted', 'hidden'] as const) {
      install();
      const source = track() as unknown as Record<string, unknown>;
      const pipeline = await createLookPipeline(
        source as unknown as MediaStreamTrack,
        'WARM',
        (why) => failures.push(why),
      );
      if (change === 'ended') source.readyState = 'ended';
      if (change === 'off') source.enabled = false;
      if (change === 'muted') source.muted = true;
      if (change === 'hidden') pipeline.setPaused(true);
      await vi.advanceTimersByTimeAsync(8000);
      expect(failures, change).toEqual([]);
      pipeline.dispose();
      vi.restoreAllMocks();
    }
  });

  it('does not call a camera stalled for the time it was off: the wait starts when it is back on', async () => {
    install();
    const source = track() as unknown as { enabled: boolean };
    const pipeline = await createLookPipeline(
      source as unknown as MediaStreamTrack,
      'WARM',
      (why) => failures.push(why),
    );
    source.enabled = false;
    await vi.advanceTimersByTimeAsync(10_000);
    source.enabled = true;
    // A turn of the watch passes before the first picture arrives.
    await vi.advanceTimersByTimeAsync(1100);
    fake.video.frame?.(11_100, { presentedFrames: 1 });
    await vi.advanceTimersByTimeAsync(900);
    expect(failures).toEqual([]);
    // And a camera that stays on without a frame is still given up.
    await vi.advanceTimersByTimeAsync(3000);
    expect(failures).toEqual(['stalled']);
    pipeline.dispose();
  });

  it('uses a timer where the page has no frame callback', async () => {
    install(false);
    const pipeline = await start();
    const before = draws();
    await vi.advanceTimersByTimeAsync(1000);
    expect(draws() - before).toBeGreaterThanOrEqual(LOOK_FPS - 2);
    expect(draws() - before).toBeLessThanOrEqual(LOOK_FPS + 1);
    pipeline.dispose();
  });

  it('sets the look as the matrix of the recipe, and a flip swaps the camera inside', async () => {
    install();
    const pipeline = await start('WARM');
    const last = () => fake.gl.uniformMatrix4fv!.mock.calls.at(-1)!;
    expect(Array.from(last()[2] as number[])).toEqual(lookUniforms('WARM').matrix);
    pipeline.setLook('NOIR');
    expect(Array.from(last()[2] as number[])).toEqual(lookUniforms('NOIR').matrix);
    expect(fake.gl.uniform1i!.mock.calls.at(-1)).toEqual([{ name: 'u_grey' }, 1]);
    const flipped = track();
    pipeline.setSource(flipped);
    expect((fake.video.srcObject as unknown as { tracks: unknown[] }).tracks).toEqual([flipped]);
    pipeline.dispose();
  });

  it('draws nothing while paused (the page is hidden) and never fails for it', async () => {
    install();
    const pipeline = await start();
    pipeline.setPaused(true);
    const before = draws();
    await run(8, 24);
    expect(draws()).toBe(before);
    expect(failures).toEqual([]);
    pipeline.dispose();
  });

  it('falls back when fewer than 3 of 4 due frames are drawn for 5 seconds, once', async () => {
    install();
    const pipeline = await start();
    // The frames are due (the camera presents them) but the look cannot draw them.
    fake.video.readyState = 1;
    await run(4, 24);
    expect(failures).toEqual([]);
    await run(3, 24, 4000);
    expect(failures).toEqual(['slow']);
    pipeline.dispose();
  });

  it('does not fall back for a camera that gives few frames in low light', async () => {
    install();
    const pipeline = await start();
    await run(8, 10);
    expect(failures).toEqual([]);
    pipeline.dispose();
  });

  it('falls back when the graphics context is lost', async () => {
    install();
    const pipeline = await start();
    fake.canvas.fire('webglcontextlost');
    expect(failures).toEqual(['lost']);
    pipeline.dispose();
  });

  it('frees everything on dispose: the output, the loop and the context', async () => {
    install();
    const pipeline = await start();
    pipeline.dispose();
    expect(fake.output.stop).toHaveBeenCalled();
    expect(fake.video.cancelled).toEqual([7]);
    expect(fake.video.srcObject).toBeNull();
    expect(fake.gl.loseContext).toHaveBeenCalled();
    // A late frame draws nothing.
    const before = draws();
    fake.video.frame?.(5000, { presentedFrames: 99 });
    expect(draws()).toBe(before);
  });

  it('frees the context, the timer and the video when the shader does not compile', async () => {
    install();
    const real = fake.canvas.getContext();
    fake.canvas.getContext.mockReturnValue(
      new Proxy(real as object, {
        get: (target, key: string) =>
          key === 'getShaderParameter' ? () => false : (target as Record<string, unknown>)[key],
      }) as never,
    );
    await expect(start()).rejects.toThrow('The look shader did not compile');
    expect(document.body.contains(fake.video)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('frees the context, the timer and the video when the canvas gives no stream', async () => {
    install();
    fake.canvas.captureStream.mockImplementation(() => {
      throw new Error('captureStream refused');
    });
    await expect(start()).rejects.toThrow('captureStream refused');
    expect(fake.gl.loseContext).toHaveBeenCalled();
    expect(document.body.contains(fake.video)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(fake.video.cancelled).toEqual([7]);
  });

  it('is not started for a camera that gives no picture', async () => {
    install();
    fake.video.videoWidth = 0;
    const attempt = start().catch((error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(4000);
    expect(await attempt).toBe('The camera gave no picture');
    expect(fake.gl.loseContext).toHaveBeenCalled();
  });
});

describe('the probe', () => {
  afterEach(resetLooksProbe);
  it('is false where there is no WebGL2 or no captureStream, and true where both work', () => {
    install();
    resetLooksProbe();
    expect(looksSupported()).toBe(true);
    resetLooksProbe();
    fake.canvas.getContext.mockReturnValue(null as never);
    expect(looksSupported()).toBe(false);
    resetLooksProbe();
    fake.canvas.getContext.mockReturnValue({} as never);
    (fake.canvas as { captureStream?: unknown }).captureStream = undefined;
    expect(looksSupported()).toBe(false);
  });

  it('is false when the shader does not compile', () => {
    install();
    resetLooksProbe();
    const real = fake.canvas.getContext();
    fake.canvas.getContext.mockReturnValue(
      new Proxy(real as object, {
        get: (target, key: string) =>
          key === 'getShaderParameter' ? () => false : (target as Record<string, unknown>)[key],
      }) as never,
    );
    expect(looksSupported()).toBe(false);
  });
});
