import { RECIPES, type FlashFilter } from '@/lib/flash-composer/filters';

/**
 * Looks for the camera of a Live: the Flash's own recipes, drawn on the GPU into a canvas whose
 * stream is what is published. Nothing is read back (no `getImageData`), no `ctx.filter` and no
 * per-pixel loop in script. The recipes are read as data from the Flash, never copied here.
 */
export type Look = FlashFilter;
export const LOOKS: readonly Look[] = ['NONE', 'WARM', 'COOL', 'MONO', 'FADE', 'VIVID', 'NOIR'];

/** The pictures a second at most, as the spec says: a phone does not heat for a Live. */
export const LOOK_FPS = 24;
/** The output keeps the camera's own shape and is never larger than this (long and short side). */
export const LOOK_MAX_LONG = 1280;
export const LOOK_MAX_SHORT = 720;
/** Fewer than this share of the frames that were due, drawn for this long, and the look goes. */
export const LOOK_MIN_SHARE = 0.75;
export const LOOK_SLOW_SECONDS = 5;
/** Fewer due frames than this in the window say nothing about the phone: a camera that gives none. */
const LOOK_MIN_DUE = 20;
/** How long a camera may take to give its first picture before the look is not tried. */
const FIRST_FRAME_MS = 3_000;
/** A live, enabled camera on a showing page that gives no frame for this long is not drawn. */
const STALL_MS = 3_000;

const LUMA = [0.2126729, 0.7151522, 0.072175] as const;

const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const toSrgb = (l: number) => (l <= 0.0031308 ? 12.92 * l : 1.055 * l ** (1 / 2.4) - 0.055);

export type LookUniforms = {
  /** The grey step: the luminance in linear light, back to sRGB, before the matrix. */
  grey: boolean;
  /** A 4x4 matrix, column-major as GL takes it: rgb out = the first three rows times (rgb, 1). */
  matrix: number[];
};

/**
 * One look as the shader takes it. The Flash's recipe is a grey step, a 3x3 matrix, a saturation,
 * a gain and an offset; all but the grey step are linear, so they are one matrix:
 * gain * saturation * recomb, with the offset in the last column. The saturation is on luma (the
 * Flash's own is in LCh, which a shader of one pass cannot do cheaply): close, not identical.
 */
export function lookUniforms(look: Look): LookUniforms {
  const recipe = RECIPES[look];
  const recomb = recipe.recomb ?? [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  const s = recipe.saturation ?? 1;
  const [gain, offset] = recipe.linear ?? [1, 0];
  // out = luma + s * (c - luma): s on the diagonal, (1 - s) times the luma weights everywhere.
  const sat = [0, 1, 2].map((row) =>
    [0, 1, 2].map((col) => (row === col ? s : 0) + (1 - s) * LUMA[col]!),
  );
  const m3 = [0, 1, 2].map((row) =>
    [0, 1, 2].map(
      (col) => gain * [0, 1, 2].reduce((sum, k) => sum + sat[row]![k]! * recomb[k]![col]!, 0),
    ),
  );
  const o = offset / 255;
  const matrix = [
    ...[0, 1, 2].map((row) => m3[row]![0]!).concat(0),
    ...[0, 1, 2].map((row) => m3[row]![1]!).concat(0),
    ...[0, 1, 2].map((row) => m3[row]![2]!).concat(0),
    o,
    o,
    o,
    1,
  ];
  return { grey: Boolean(recipe.grey), matrix };
}

/** What the shader does to one colour (0 to 255 a channel), in script: the tests' reference. */
export function lookColour(look: Look, r: number, g: number, b: number): [number, number, number] {
  const { grey, matrix } = lookUniforms(look);
  let c: [number, number, number] = [r / 255, g / 255, b / 255];
  if (grey) {
    const y = LUMA[0] * toLinear(c[0]) + LUMA[1] * toLinear(c[1]) + LUMA[2] * toLinear(c[2]);
    const v = toSrgb(y);
    c = [v, v, v];
  }
  const out = [0, 1, 2].map((row) => {
    const value =
      matrix[row]! * c[0] + matrix[4 + row]! * c[1] + matrix[8 + row]! * c[2] + matrix[12 + row]!;
    return Math.round(Math.min(1, Math.max(0, value)) * 255);
  });
  return [out[0]!, out[1]!, out[2]!];
}

export const VERTEX_SHADER = `#version 300 es
out vec2 v_uv;
void main() {
  // One triangle over the whole canvas; the picture's top row is the canvas's top row.
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  v_uv = vec2(p.x, 1.0 - p.y);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

export const FRAGMENT_SHADER = `#version 300 es
precision highp float;
uniform sampler2D u_tex;
uniform mat4 u_m;
uniform bool u_grey;
in vec2 v_uv;
out vec4 o;
vec3 toLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}
float toSrgb(float l) {
  return l <= 0.0031308 ? 12.92 * l : 1.055 * pow(l, 1.0 / 2.4) - 0.055;
}
void main() {
  vec3 c = texture(u_tex, v_uv).rgb;
  if (u_grey) {
    float y = dot(toLinear(c), vec3(${LUMA.join(', ')}));
    c = vec3(toSrgb(y));
  }
  o = vec4(clamp((u_m * vec4(c, 1.0)).rgb, 0.0, 1.0), 1.0);
}`;

type Gl = WebGL2RenderingContext;

function compile(gl: Gl, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function link(gl: Gl): WebGLProgram | null {
  const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
  const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
  const program = gl.createProgram();
  if (!vertex || !fragment || !program) return null;
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

let supported: boolean | undefined;

/**
 * Whether this browser can give looks at all: WebGL2, a canvas that captures a stream and a shader
 * that compiles. Decided once, at load, and quietly: a browser that cannot has no "Looks" button.
 */
export function looksSupported(): boolean {
  if (supported !== undefined) return supported;
  supported = false;
  if (typeof document === 'undefined') return supported;
  try {
    const canvas = document.createElement('canvas');
    if (typeof canvas.captureStream !== 'function') return supported;
    const gl = canvas.getContext('webgl2');
    if (!gl) return supported;
    const program = link(gl);
    supported = program !== null;
    if (program) gl.deleteProgram(program);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    supported = false;
  }
  return supported;
}

/** Tests ask again after changing what the browser has. */
export function resetLooksProbe() {
  supported = undefined;
}

export type LookFailure = 'slow' | 'lost' | 'stalled';

export type LookPipeline = {
  /** The track to publish: the camera with the look on, at the camera's own shape. */
  output: MediaStreamTrack;
  setLook: (look: Look) => void;
  /** The camera changed (a flip): the same output goes on. */
  setSource: (track: MediaStreamTrack) => void;
  /** A hidden page draws nothing: the raw camera is published meanwhile. */
  setPaused: (paused: boolean) => void;
  /** Frames drawn and frames that were due, in the last window: what the fall back looks at. */
  stats: () => { drawn: number; due: number };
  dispose: () => void;
};

type FrameVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (
    callback: (now: number, meta: { presentedFrames?: number }) => void,
  ) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

/** The size of the output for a picture of this size: never larger, never scaled otherwise. */
export function outputSize(width: number, height: number): { width: number; height: number } {
  const long = Math.max(width, height);
  const short = Math.min(width, height);
  const k = Math.min(1, LOOK_MAX_LONG / long, LOOK_MAX_SHORT / short);
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

/**
 * Draws the camera through a look into a canvas and gives its stream's track. Rejects when the
 * graphics cannot start or the camera gives no picture in time; the caller then keeps the raw
 * camera and says nothing. `onFail` is called once if the look costs too much, the graphics
 * context is lost or the camera stops giving frames: the caller goes back to the raw camera.
 *
 * The camera is played in a `<video>` that is in the page, one pixel, out of the accessibility
 * tree and removed at the end: a video that is not in the document may get no frames in Safari.
 */
export async function createLookPipeline(
  source: MediaStreamTrack,
  look: Look,
  onFail: (why: LookFailure) => void,
): Promise<LookPipeline> {
  const canvas = document.createElement('canvas');
  const video: FrameVideo = document.createElement('video');
  let gl: Gl | undefined;
  let stream: MediaStream | undefined;
  let current = source;

  let disposed = false;
  let paused = false;
  let failed = false;
  let handle: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let windowTimer: ReturnType<typeof setInterval> | undefined;
  // The pace: the time the next picture is due. It moves by one period, so a camera of 30 a second
  // is drawn at 24 and one of 15 at 15; a late frame never makes a queue of due ones.
  let nextDue: number | undefined;
  let lastPresented: number | undefined;
  let lastFrameAt = performance.now();
  // The window: real milliseconds, frames due (the camera's own, at the pace's rate at most) and
  // frames drawn since the last tick of the timer.
  let windowStart = performance.now();
  let due = 0;
  let drawn = 0;
  const buckets: { ms: number; due: number; drawn: number }[] = [];

  function disposeNow() {
    if (disposed) return;
    disposed = true;
    clearInterval(windowTimer);
    clearTimeout(timer);
    if (handle !== undefined) video.cancelVideoFrameCallback?.(handle);
    canvas.removeEventListener('webglcontextlost', onLost);
    video.srcObject = null;
    video.remove();
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  }

  const fail = (why: LookFailure) => {
    if (failed || disposed) return;
    failed = true;
    onFail(why);
  };
  function onLost(event: Event) {
    event.preventDefault();
    fail('lost');
  }

  try {
    const context = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'low-power',
    });
    if (!context) throw new Error('No WebGL2');
    const g: Gl = context;
    gl = g;
    const program = link(g);
    if (!program) throw new Error('The look shader did not compile');
    g.useProgram(program);
    const texture = g.createTexture();
    g.bindTexture(g.TEXTURE_2D, texture);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.LINEAR);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
    const matrixAt = g.getUniformLocation(program, 'u_m');
    const greyAt = g.getUniformLocation(program, 'u_grey');
    g.uniform1i(g.getUniformLocation(program, 'u_tex'), 0);
    canvas.addEventListener('webglcontextlost', onLost);

    const setUniforms = (next: Look) => {
      const { grey, matrix } = lookUniforms(next);
      g.uniformMatrix4fv(matrixAt, false, matrix);
      g.uniform1i(greyAt, grey ? 1 : 0);
    };
    setUniforms(look);

    video.muted = true;
    video.playsInline = true;
    video.setAttribute('aria-hidden', 'true');
    video.setAttribute('tabindex', '-1');
    // In the page, but nothing to see or to reach: one pixel, no events, behind everything.
    Object.assign(video.style, {
      position: 'fixed',
      left: '0',
      bottom: '0',
      width: '1px',
      height: '1px',
      opacity: '0.01',
      pointerEvents: 'none',
      zIndex: '-1',
    });
    document.body.appendChild(video);

    const play = () => {
      void video.play?.()?.catch(() => undefined);
    };
    /** Asks for the next frame, dropping a request that may be lost (a video that was stalled). */
    const request = () => {
      if (disposed) return;
      clearTimeout(timer);
      if (handle !== undefined) video.cancelVideoFrameCallback?.(handle);
      handle = undefined;
      timer = undefined;
      if (video.requestVideoFrameCallback) {
        handle = video.requestVideoFrameCallback(onFrame);
      } else {
        timer = setTimeout(() => onFrame(performance.now()), 1000 / LOOK_FPS);
      }
    };
    const attach = (track: MediaStreamTrack) => {
      current = track;
      lastFrameAt = performance.now();
      lastPresented = undefined;
      video.srcObject = new MediaStream([track]);
      play();
      request();
    };

    const draw = () => {
      const width = video.videoWidth;
      const height = video.videoHeight;
      if (!width || !height || video.readyState < 2) return;
      const size = outputSize(width, height);
      if (canvas.width !== size.width || canvas.height !== size.height) {
        canvas.width = size.width;
        canvas.height = size.height;
        g.viewport(0, 0, size.width, size.height);
      }
      g.activeTexture(g.TEXTURE0);
      g.bindTexture(g.TEXTURE_2D, texture);
      g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, video);
      g.drawArrays(g.TRIANGLES, 0, 3);
      drawn += 1;
    };

    function onFrame(now: number, meta?: { presentedFrames?: number }) {
      handle = undefined;
      timer = undefined;
      if (disposed) return;
      lastFrameAt = performance.now();
      if (!paused) {
        if (meta?.presentedFrames !== undefined) {
          if (lastPresented !== undefined) due += Math.max(0, meta.presentedFrames - lastPresented);
          lastPresented = meta.presentedFrames;
        } else {
          due += 1;
        }
        const period = 1000 / LOOK_FPS;
        if (nextDue === undefined || now - nextDue > period) nextDue = now;
        // Half a period of slack: a frame that comes a little early (jitter) is not skipped for it.
        if (now + period / 2 >= nextDue) {
          nextDue += period;
          draw();
        }
      }
      request();
    }

    // The window of real time closes every second: a phone that draws fewer than 3 of every 4
    // frames that were due, over five seconds with the page showing, goes back to the raw camera.
    // A camera that stops giving frames (a phone back from the background) goes back too.
    windowTimer = setInterval(() => {
      const now = performance.now();
      const ms = now - windowStart;
      windowStart = now;
      if (disposed || paused) {
        buckets.length = 0;
        due = 0;
        drawn = 0;
        return;
      }
      if (current.readyState !== 'live' || !current.enabled || current.muted) {
        // Off, muted (a call) or ended: no frames are due. The wait starts when it is back on.
        lastFrameAt = now;
      } else if (now - lastFrameAt >= STALL_MS) {
        fail('stalled');
        return;
      }
      // The camera's frames at the pace's rate at most, for the time that really passed: a busy
      // thread that stretches the timer asks for more, not for less.
      buckets.push({ ms, due: Math.min(due, Math.ceil((LOOK_FPS * ms) / 1000)), drawn });
      due = 0;
      drawn = 0;
      let total = buckets.reduce((sum, bucket) => sum + bucket.ms, 0);
      while (buckets.length > 1 && total - buckets[0]!.ms >= LOOK_SLOW_SECONDS * 1000 - 100) {
        total -= buckets.shift()!.ms;
      }
      if (total >= LOOK_SLOW_SECONDS * 1000 - 100) {
        const totalDue = buckets.reduce((sum, bucket) => sum + bucket.due, 0);
        const totalDrawn = buckets.reduce((sum, bucket) => sum + bucket.drawn, 0);
        if (totalDue >= LOOK_MIN_DUE && totalDrawn < LOOK_MIN_SHARE * totalDue) fail('slow');
      }
    }, 1000);

    attach(source);

    // The first picture: the output's size is the camera's from its first frame, so the simulcast
    // layers keep their shapes. A camera that gives none in time is not given a look.
    await new Promise<void>((resolve, reject) => {
      const started = Date.now();
      const check = () => {
        if (disposed) reject(new Error('The look was let go'));
        else if (video.videoWidth > 0 && video.readyState >= 2) resolve();
        else if (Date.now() - started > FIRST_FRAME_MS)
          reject(new Error('The camera gave no picture'));
        else setTimeout(check, 50);
      };
      check();
    });
    windowStart = performance.now();
    draw();

    stream = canvas.captureStream(LOOK_FPS);
    const output = stream.getVideoTracks()[0];
    if (!output) throw new Error('The canvas gave no track');
    const captured = stream;

    return {
      output,
      setLook: (value) => {
        if (!disposed) setUniforms(value);
      },
      setSource: (track) => {
        if (!disposed) attach(track);
      },
      setPaused: (value) => {
        if (disposed) return;
        paused = value;
        lastPresented = undefined;
        nextDue = undefined;
        if (!value) {
          // Back from the background: the video may have been stopped and its callback lost.
          lastFrameAt = performance.now();
          windowStart = performance.now();
          play();
          request();
        }
      },
      stats: () => ({ drawn, due }),
      dispose: () => {
        for (const track of captured.getTracks()) track.stop();
        disposeNow();
      },
    };
  } catch (error) {
    // Whatever was made is let go: the context, the timer, the loop and the video in the page.
    for (const track of stream?.getTracks() ?? []) track.stop();
    disposeNow();
    throw error;
  }
}

const STORAGE_KEY = 'neoqlick.live.look';

/** The look the person chose last: in this browser only, never sent and never stored. */
export function readStoredLook(): Look {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return LOOKS.includes(value as Look) ? (value as Look) : 'NONE';
  } catch {
    return 'NONE';
  }
}

export function storeLook(look: Look) {
  try {
    if (look === 'NONE') window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, look);
  } catch {
    // A browser that refuses storage just forgets the look.
  }
}
