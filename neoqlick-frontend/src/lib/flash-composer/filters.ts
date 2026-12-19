/**
 * The filters of a Flash as per-pixel maths on the preview's pixels. The server applies the real
 * ones (sharp) and is the reference; this follows its recipe, order and colour spaces so the
 * preview is close: first `greyscale` (linear-light luminance), then `recomb`, then `modulate`
 * (saturation as a scale of chroma in LCh), then `linear`. No `ctx.filter` and no CSS filter: Safari
 * lacks the first and the second differs from the server.
 */
export const FLASH_FILTERS = ['NONE', 'WARM', 'COOL', 'MONO', 'FADE', 'VIVID', 'NOIR'] as const;
export type FlashFilter = (typeof FLASH_FILTERS)[number];

type Recipe = {
  grey?: boolean;
  recomb?: [[number, number, number], [number, number, number], [number, number, number]];
  saturation?: number;
  linear?: [number, number];
};

export const RECIPES: Record<FlashFilter, Recipe> = {
  NONE: {},
  WARM: {
    recomb: [
      [1.1, 0, 0],
      [0, 1, 0],
      [0, 0, 0.84],
    ],
  },
  COOL: {
    recomb: [
      [0.86, 0, 0],
      [0, 1, 0],
      [0, 0, 1.12],
    ],
  },
  MONO: { grey: true },
  FADE: { saturation: 0.78, linear: [0.78, 34] },
  VIVID: { saturation: 1.45, linear: [1.08, -10] },
  NOIR: { grey: true, linear: [1.35, -38] },
};

const clamp255 = (value: number) => Math.min(255, Math.max(0, value));

const toLinear = (v: number): number => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const toSrgb = (c: number): number => {
  const v = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
  return clamp255(v * 255);
};

// D65 white point, as the sRGB primaries.
const XN = 0.95047;
const YN = 1;
const ZN = 1.08883;
const EPS = 216 / 24389;
const KAPPA = 24389 / 27;
const f = (t: number) => (t > EPS ? Math.cbrt(t) : (KAPPA * t + 16) / 116);
const finv = (t: number) => (t ** 3 > EPS ? t ** 3 : (116 * t - 16) / KAPPA);

/** A colour with its chroma scaled in LCh (what libvips' `modulate` does for saturation). */
export function scaleChroma(
  r: number,
  g: number,
  b: number,
  factor: number,
): [number, number, number] {
  const lr = toLinear(r);
  const lg = toLinear(g);
  const lb = toLinear(b);
  const x = 0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb;
  const y = 0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb;
  const z = 0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb;
  const fx = f(x / XN);
  const fy = f(y / YN);
  const fz = f(z / ZN);
  const L = 116 * fy - 16;
  const a = 500 * (fx - fy) * factor;
  const bb = 200 * (fy - fz) * factor;
  const fy2 = (L + 16) / 116;
  const x2 = XN * finv(fy2 + a / 500);
  const y2 = YN * finv(fy2);
  const z2 = ZN * finv(fy2 - bb / 200);
  const rl = 3.2404542 * x2 - 1.5371385 * y2 - 0.4985314 * z2;
  const gl = -0.969266 * x2 + 1.8760108 * y2 + 0.041556 * z2;
  const bl = 0.0556434 * x2 - 0.2040259 * y2 + 1.0572252 * z2;
  return [toSrgb(Math.max(0, rl)), toSrgb(Math.max(0, gl)), toSrgb(Math.max(0, bl))];
}

/** One colour through a filter (0 to 255 per channel, rounded as an 8-bit image is). */
export function filterColour(
  filter: FlashFilter,
  r: number,
  g: number,
  b: number,
): [number, number, number] {
  const recipe = RECIPES[filter];
  let out: [number, number, number] = [r, g, b];
  if (recipe.grey) {
    const y =
      0.2126729 * toLinear(out[0]) + 0.7151522 * toLinear(out[1]) + 0.072175 * toLinear(out[2]);
    const grey = Math.round(toSrgb(y));
    out = [grey, grey, grey];
  }
  if (recipe.recomb) {
    const m = recipe.recomb;
    out = [
      Math.floor(clamp255(m[0][0] * out[0] + m[0][1] * out[1] + m[0][2] * out[2])),
      Math.floor(clamp255(m[1][0] * out[0] + m[1][1] * out[1] + m[1][2] * out[2])),
      Math.floor(clamp255(m[2][0] * out[0] + m[2][1] * out[1] + m[2][2] * out[2])),
    ];
  }
  if (recipe.saturation !== undefined) {
    const s = scaleChroma(out[0], out[1], out[2], recipe.saturation);
    out = [Math.round(s[0]), Math.round(s[1]), Math.round(s[2])];
  }
  if (recipe.linear) {
    const [a, c] = recipe.linear;
    out = [clamp255(a * out[0] + c), clamp255(a * out[1] + c), clamp255(a * out[2] + c)];
  }
  return [Math.floor(out[0]), Math.floor(out[1]), Math.floor(out[2])];
}

/** Applies a filter to RGBA pixels in place (alpha untouched). */
export function applyFilterToPixels(data: Uint8ClampedArray, filter: FlashFilter): void {
  if (filter === 'NONE') return;
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b] = filterColour(filter, data[i]!, data[i + 1]!, data[i + 2]!);
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
  }
}

/** A rough CSS stand-in for browsers that block reading pixels back (the preview only). */
export const CSS_APPROXIMATION: Record<FlashFilter, string> = {
  NONE: 'none',
  WARM: 'sepia(0.25) saturate(1.1)',
  COOL: 'hue-rotate(10deg) saturate(0.95)',
  MONO: 'grayscale(1)',
  FADE: 'contrast(0.8) brightness(1.1) saturate(0.78)',
  VIVID: 'saturate(1.45) contrast(1.08)',
  NOIR: 'grayscale(1) contrast(1.35) brightness(0.85)',
};
