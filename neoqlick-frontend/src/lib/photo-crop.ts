/**
 * The maths of the 3:4 photo cropper (no DOM, so it is tested alone). Everything is in fractions of
 * the photo as it is shown, turned the right way up (after EXIF rotation), top-left origin: the
 * same fractions the API's `crop` field takes.
 *
 * The state is `{ zoom, cx, cy }`: the zoom (1 = the window just covers the photo, no empty space)
 * and the centre of the window on the photo. Window-size independent: only pans need the window's
 * pixel width.
 */

/** The window's proportion: width over height. */
export const CROP_RATIO = 3 / 4;
/** The most the person can zoom in. */
export const MAX_ZOOM = 5;
/** The smallest crop the API takes, in pixels of the photo it receives. */
export const MIN_CROP_WIDTH = 300;
export const MIN_CROP_HEIGHT = 400;

export type CropView = { zoom: number; cx: number; cy: number };
export type Crop = { x: number; y: number; w: number; h: number };
export type Size = { width: number; height: number };

/** The biggest 3:4 window on a photo, as fractions of it (zoom 1). */
export function baseCrop({ width, height }: Size): { w: number; h: number } {
  if (width / height > CROP_RATIO) return { w: (CROP_RATIO * height) / width, h: 1 };
  return { w: 1, h: width / CROP_RATIO / height };
}

/** The room kept over the API's minimum: its snap to 3:4 and its floor can lose a pixel. */
export const CROP_MARGIN = 1.02;

/**
 * The most zoom that keeps the crop at least MIN_CROP_* pixels (plus CROP_MARGIN) of `sent`, the
 * photo the API really gets (after the browser's shrink).
 */
export function maxZoomFor(shown: Size, sent: Size): number {
  const base = baseCrop(shown);
  const fit = Math.min(
    (base.w * sent.width) / (MIN_CROP_WIDTH * CROP_MARGIN),
    (base.h * sent.height) / (MIN_CROP_HEIGHT * CROP_MARGIN),
  );
  return Math.max(1, Math.min(MAX_ZOOM, fit));
}

/** Whether even the biggest window is under the API's minimum: the photo is too small. */
export function isTooSmall(shown: Size, sent: Size): boolean {
  const base = baseCrop(shown);
  return base.w * sent.width < MIN_CROP_WIDTH - 0.5 || base.h * sent.height < MIN_CROP_HEIGHT - 0.5;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** The view with the zoom within 1..maxZoom and the window kept inside the photo. */
export function clampView(view: CropView, shown: Size, maxZoom = MAX_ZOOM): CropView {
  const zoom = clamp(Number.isFinite(view.zoom) ? view.zoom : 1, 1, Math.max(1, maxZoom));
  const base = baseCrop(shown);
  const halfW = base.w / zoom / 2;
  const halfH = base.h / zoom / 2;
  return {
    zoom,
    cx: clamp(view.cx, halfW, 1 - halfW),
    cy: clamp(view.cy, halfH, 1 - halfH),
  };
}

/** The first view: the photo covers the window and is centred. */
export function initialView(): CropView {
  return { zoom: 1, cx: 0.5, cy: 0.5 };
}

/** The crop a view shows, as the API takes it. */
export function cropOf(view: CropView, shown: Size, maxZoom = MAX_ZOOM): Crop {
  const v = clampView(view, shown, maxZoom);
  const base = baseCrop(shown);
  const w = base.w / v.zoom;
  const h = base.h / v.zoom;
  return { x: v.cx - w / 2, y: v.cy - h / 2, w, h };
}

/** The crop rounded for the form, never leaving the photo after rounding. */
export function cropField(crop: Crop): string {
  const r = (n: number) => Math.round(n * 1e6) / 1e6;
  const w = r(crop.w);
  const h = r(crop.h);
  const x = clamp(r(crop.x), 0, 1 - w);
  const y = clamp(r(crop.y), 0, 1 - h);
  return JSON.stringify({ x, y, w, h });
}

/**
 * The view after dragging the photo by (dx, dy) pixels in a window `windowWidth` pixels wide:
 * the photo follows the finger, so the window's centre moves the other way.
 */
export function panView(
  view: CropView,
  dx: number,
  dy: number,
  windowWidth: number,
  shown: Size,
  maxZoom = MAX_ZOOM,
): CropView {
  const { w, h } = cropOf(view, shown, maxZoom);
  const windowHeight = windowWidth / CROP_RATIO;
  return clampView(
    {
      zoom: view.zoom,
      cx: view.cx - (dx * w) / windowWidth,
      cy: view.cy - (dy * h) / windowHeight,
    },
    shown,
    maxZoom,
  );
}

/**
 * The view at another zoom, keeping the photo point under (fx, fy) (0..1 across the window) where
 * it is, so the wheel and the pinch zoom towards the pointer.
 */
export function zoomView(
  view: CropView,
  zoom: number,
  fx: number,
  fy: number,
  shown: Size,
  maxZoom = MAX_ZOOM,
): CropView {
  const before = cropOf(view, shown, maxZoom);
  const px = before.x + fx * before.w;
  const py = before.y + fy * before.h;
  const base = baseCrop(shown);
  const next = clamp(zoom, 1, Math.max(1, maxZoom));
  const w = base.w / next;
  const h = base.h / next;
  return clampView(
    { zoom: next, cx: px - fx * w + w / 2, cy: py - fy * h + h / 2 },
    shown,
    maxZoom,
  );
}
