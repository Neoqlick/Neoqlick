import { BadRequestException } from '@nestjs/common';
import { inflateSync } from 'node:zlib';
import sharp, { type OutputInfo } from 'sharp';

/** The code of every refused overlay: one message, so nothing is learned about which rule failed. */
export const OVERLAY_INVALID = 'OVERLAY_INVALID';
export const overlayInvalid = (): BadRequestException =>
  new BadRequestException({ message: 'The overlay is not valid', code: OVERLAY_INVALID });

export const OVERLAY_MAX_BYTES = 4 * 1024 * 1024;
export const OVERLAY_MIN_WIDTH = 360;
export const OVERLAY_MIN_HEIGHT = 640;
export const OVERLAY_MAX_WIDTH = 2160;
export const OVERLAY_MAX_HEIGHT = 3840;
export const OVERLAY_MAX_PIXELS = 2160 * 3840;
/** An ancillary chunk may be this long, and all of them together this long. */
export const CHUNK_MAX_BYTES = 64 * 1024;
export const CHUNKS_MAX_BYTES = 256 * 1024;
/** A compressed ancillary chunk may inflate to this much and no more. */
export const INFLATE_MAX_BYTES = 1024 * 1024;
/** Alpha at or above this counts as opaque for the cap (above 0.5). */
export const OPAQUE_ALPHA = 128;
/** The cap: more than this share of the overlay's own pixels opaque is refused. */
export const OPAQUE_SHARE_PERCENT = 35;
/** Alpha at or above this is part of the mask the boxes are taken on. */
export const MASK_ALPHA = 32;
/** The mask is analysed on a grid this wide (the height follows the 9:16 frame). */
const GRID_WIDTH = 360;
const GRID_HEIGHT = 640;
/** At most this many component boxes, besides the box of the whole mask. */
export const MAX_COMPONENT_BOXES = 8;
/** A component box is kept above this share of each side and of the frame's area. */
export const MIN_SIDE_SHARE = 0.03;
export const MIN_AREA_SHARE = 0.0025;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export interface PngHeader {
  width: number;
  height: number;
  hasAlpha: boolean;
}

/**
 * Inflates what a compressed chunk holds and returns how many bytes it came to. The cap is one for
 * all the chunks of a file (`room` is what is left of it), so many small chunks cannot add up.
 */
function inflateBounded(bytes: Buffer, room: number): number {
  return inflateSync(bytes, { maxOutputLength: Math.max(1, room) }).length;
}

/** The index after the first zero byte at or after `from`, or -1. */
function afterZero(bytes: Buffer, from: number): number {
  const at = bytes.indexOf(0, from);
  return at === -1 ? -1 : at + 1;
}

/**
 * Reads a PNG's chunks without decoding it: the signature, the header (size, depth, colour type),
 * an animation chunk, the size of every ancillary chunk and of all of them, and a bounded inflate of
 * the compressed ones. Throws `OVERLAY_INVALID` for anything wrong; nothing is decoded here.
 */
export function scanPng(bytes: Buffer): PngHeader {
  if (bytes.length < 8 + 25 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) throw overlayInvalid();
  let at = 8;
  let header: PngHeader | null = null;
  let colourType = -1;
  let transparency = false;
  let ancillary = 0;
  let inflated = 0;
  let ended = false;
  let first = true;
  while (at + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.toString('latin1', at + 4, at + 8);
    const start = at + 8;
    const end = start + length;
    if (end + 4 > bytes.length) throw overlayInvalid();
    if (first && type !== 'IHDR') throw overlayInvalid();
    first = false;
    if (type === 'acTL') throw overlayInvalid();
    if (type !== 'IDAT') {
      if (length > CHUNK_MAX_BYTES) throw overlayInvalid();
      ancillary += length;
      if (ancillary > CHUNKS_MAX_BYTES) throw overlayInvalid();
    }
    const data = bytes.subarray(start, end);
    if (type === 'IHDR') {
      if (length !== 13) throw overlayInvalid();
      const width = data.readUInt32BE(0);
      const height = data.readUInt32BE(4);
      const depth = data[8] ?? 0;
      colourType = data[9] ?? -1;
      if (!(width >= 1 && height >= 1)) throw overlayInvalid();
      if (![1, 2, 4, 8, 16].includes(depth) || ![0, 2, 3, 4, 6].includes(colourType)) {
        throw overlayInvalid();
      }
      header = { width, height, hasAlpha: colourType === 4 || colourType === 6 };
    } else if (type === 'tRNS') {
      transparency = true;
    } else if (type === 'iCCP' || type === 'zTXt') {
      const body = afterZero(data, 0);
      if (body === -1 || body >= data.length) throw overlayInvalid();
      try {
        inflated += inflateBounded(data.subarray(body + 1), INFLATE_MAX_BYTES - inflated);
      } catch {
        throw overlayInvalid();
      }
    } else if (type === 'iTXt') {
      // keyword, 0, compression flag, method, language, 0, translated keyword, 0, text.
      const afterKeyword = afterZero(data, 0);
      if (afterKeyword === -1 || afterKeyword + 2 > data.length) throw overlayInvalid();
      if (data[afterKeyword] === 1) {
        const afterLanguage = afterZero(data, afterKeyword + 2);
        const afterTranslated = afterLanguage === -1 ? -1 : afterZero(data, afterLanguage);
        if (afterTranslated === -1) throw overlayInvalid();
        try {
          inflated += inflateBounded(data.subarray(afterTranslated), INFLATE_MAX_BYTES - inflated);
        } catch {
          throw overlayInvalid();
        }
      }
    } else if (type === 'IEND') {
      ended = true;
      break;
    }
    at = end + 4;
  }
  if (!header || !ended) throw overlayInvalid();
  if (!header.hasAlpha && transparency && colourType !== -1) header.hasAlpha = true;
  return header;
}

/** The header rules that need no decoding: the alpha channel, the size, the 9:16 ratio. */
export function assertOverlayShape(header: PngHeader): void {
  const { width, height } = header;
  if (!header.hasAlpha) throw overlayInvalid();
  if (
    width < OVERLAY_MIN_WIDTH ||
    height < OVERLAY_MIN_HEIGHT ||
    width > OVERLAY_MAX_WIDTH ||
    height > OVERLAY_MAX_HEIGHT ||
    width * height > OVERLAY_MAX_PIXELS
  ) {
    throw overlayInvalid();
  }
  if (Math.abs(16 * width - 9 * height) > 16) throw overlayInvalid();
}

/** More than 35 % of the pixels at alpha 128 or more (integer arithmetic: 35.00 % passes). */
export function tooOpaque(alpha: Uint8Array | Buffer, pixels: number): boolean {
  let opaque = 0;
  for (let i = 0; i < pixels; i += 1) if ((alpha[i] ?? 0) >= OPAQUE_ALPHA) opaque += 1;
  return opaque * 100 > pixels * OPAQUE_SHARE_PERCENT;
}

export interface Overlay {
  width: number;
  height: number;
  /** 8-bit straight RGBA, `width * height * 4` bytes. */
  rgba: Buffer;
}

/**
 * A valid overlay or `OVERLAY_INVALID`: the size, the chunks, the shape from the header, the decode
 * (8-bit, no metadata, a pixel limit of its own) and the 35 % cap.
 */
export async function readOverlay(bytes: Buffer): Promise<Overlay> {
  if (bytes.length === 0 || bytes.length > OVERLAY_MAX_BYTES) throw overlayInvalid();
  const header = scanPng(bytes);
  assertOverlayShape(header);
  let decoded: { data: Buffer; info: OutputInfo };
  try {
    decoded = await sharp(bytes, { limitInputPixels: OVERLAY_MAX_PIXELS, failOn: 'error' })
      .ensureAlpha()
      .raw({ depth: 'uchar' })
      .toBuffer({ resolveWithObject: true });
  } catch {
    throw overlayInvalid();
  }
  const { data, info } = decoded;
  if (info.width !== header.width || info.height !== header.height || info.channels !== 4) {
    throw overlayInvalid();
  }
  const pixels = info.width * info.height;
  const alpha = Buffer.alloc(pixels);
  for (let i = 0; i < pixels; i += 1) alpha[i] = data[i * 4 + 3] ?? 0;
  if (tooOpaque(alpha, pixels)) throw overlayInvalid();
  return { width: info.width, height: info.height, rgba: data };
}

// ---- The boxes ----------------------------------------------------------------------------------

/** A box as fractions of the frame: left, top, right, bottom, each 0 to 1. */
export interface FrameBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** The sum of a mask in every window of radius `r` (clipped at the edges), via an integral image. */
function windowSums(mask: Uint8Array, w: number, h: number, r: number): Uint32Array {
  const stride = w + 1;
  const integral = new Uint32Array(stride * (h + 1));
  for (let y = 0; y < h; y += 1) {
    let row = 0;
    for (let x = 0; x < w; x += 1) {
      row += mask[y * w + x] ?? 0;
      integral[(y + 1) * stride + x + 1] = (integral[y * stride + x + 1] ?? 0) + row;
    }
  }
  const out = new Uint32Array(w * h);
  for (let y = 0; y < h; y += 1) {
    const top = Math.max(0, y - r);
    const bottom = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x += 1) {
      const left = Math.max(0, x - r);
      const right = Math.min(w, x + r + 1);
      out[y * w + x] =
        (integral[bottom * stride + right] ?? 0) -
        (integral[top * stride + right] ?? 0) -
        (integral[bottom * stride + left] ?? 0) +
        (integral[top * stride + left] ?? 0);
    }
  }
  return out;
}

/** Erosion: a pixel stays only when its whole window (a full one, not clipped) is set. */
function erode(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const sums = windowSums(mask, w, h, r);
  const out = new Uint8Array(w * h);
  const full = (2 * r + 1) * (2 * r + 1);
  for (let y = r; y < h - r; y += 1) {
    for (let x = r; x < w - r; x += 1) {
      if ((sums[y * w + x] ?? 0) === full) out[y * w + x] = 1;
    }
  }
  return out;
}

/** Dilation: a pixel is set when anything in its window is set. */
function dilate(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const sums = windowSums(mask, w, h, r);
  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i += 1) out[i] = (sums[i] ?? 0) > 0 ? 1 : 0;
  return out;
}

/** The alpha channel on the analysis grid, thresholded at `MASK_ALPHA`. */
async function alphaMask(overlay: Overlay): Promise<Uint8Array> {
  const { data } = await sharp(overlay.rgba, {
    raw: { width: overlay.width, height: overlay.height, channels: 4 },
  })
    .extractChannel(3)
    .resize(GRID_WIDTH, GRID_HEIGHT, { fit: 'fill' })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const mask = new Uint8Array(GRID_WIDTH * GRID_HEIGHT);
  for (let i = 0; i < mask.length; i += 1) mask[i] = (data[i] ?? 0) >= MASK_ALPHA ? 1 : 0;
  return mask;
}

/**
 * The boxes a pasted picture can hide in, as fractions of the frame. The mask is the overlay's alpha
 * from 32 up. It is opened first (eroded, then dilated, radius about 1 % of the width) so a thin line
 * or a thin caption cannot join pieces, then dilated by the same radius to bridge the gaps inside
 * one piece (a letter to its neighbour). Each 8-connected component of that is a box (the bounding
 * box of the opened pixels in it), at most the 8 largest, above a relative minimum size; the box of
 * the whole opened mask and the box of the raw mask are two more. Limit: a band thicker than the
 * opening still joins what it touches into one component; the box of the whole then covers both.
 */
export async function overlayBoxes(overlay: Overlay): Promise<FrameBox[]> {
  const w = GRID_WIDTH;
  const h = GRID_HEIGHT;
  const radius = Math.max(1, Math.ceil(0.01 * w));
  const raw = await alphaMask(overlay);
  const boxes: FrameBox[] = [];
  const whole = boxOf(raw, w, h);
  if (whole) boxes.push(whole);
  const opened = dilate(erode(raw, w, h, radius), w, h, radius);
  const openedBox = boxOf(opened, w, h);
  if (openedBox && (!whole || !sameBox(whole, openedBox))) boxes.push(openedBox);
  const joined = dilate(opened, w, h, radius);
  // Label the 8-connected components of `joined`; measure each on the opened pixels inside it.
  const label = new Int32Array(w * h);
  const parts: { count: number; x0: number; y0: number; x1: number; y1: number }[] = [];
  const stack: number[] = [];
  for (let start = 0; start < joined.length; start += 1) {
    if (joined[start] === 0 || label[start] !== 0) continue;
    const id = parts.length + 1;
    const part = { count: 0, x0: w, y0: h, x1: -1, y1: -1 };
    label[start] = id;
    stack.push(start);
    while (stack.length > 0) {
      const at = stack.pop() as number;
      const x = at % w;
      const y = (at - x) / w;
      if (opened[at] === 1) {
        part.count += 1;
        if (x < part.x0) part.x0 = x;
        if (y < part.y0) part.y0 = y;
        if (x > part.x1) part.x1 = x;
        if (y > part.y1) part.y1 = y;
      }
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const next = ny * w + nx;
          if (joined[next] === 1 && label[next] === 0) {
            label[next] = id;
            stack.push(next);
          }
        }
      }
    }
    if (part.count > 0) parts.push(part);
  }
  parts.sort((a, b) => b.count - a.count);
  for (const part of parts.slice(0, MAX_COMPONENT_BOXES)) {
    const width = part.x1 - part.x0 + 1;
    const height = part.y1 - part.y0 + 1;
    if (width < MIN_SIDE_SHARE * w || height < MIN_SIDE_SHARE * h) continue;
    if (width * height < MIN_AREA_SHARE * w * h) continue;
    boxes.push({
      x0: part.x0 / w,
      y0: part.y0 / h,
      x1: (part.x1 + 1) / w,
      y1: (part.y1 + 1) / h,
    });
  }
  return boxes;
}

function boxOf(mask: Uint8Array, w: number, h: number): FrameBox | null {
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (mask[y * w + x] !== 1) continue;
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? null : { x0: x0 / w, y0: y0 / h, x1: (x1 + 1) / w, y1: (y1 + 1) / h };
}

const sameBox = (a: FrameBox, b: FrameBox): boolean =>
  Math.abs(a.x0 - b.x0) + Math.abs(a.y0 - b.y0) + Math.abs(a.x1 - b.x1) + Math.abs(a.y1 - b.y1) <
  1e-9;

/** A box as a pixel rectangle of an image `width` by `height`, or null when it is too small to hash. */
export function boxRect(
  box: FrameBox,
  width: number,
  height: number,
): { left: number; top: number; width: number; height: number } | null {
  const left = Math.max(0, Math.floor(box.x0 * width));
  const top = Math.max(0, Math.floor(box.y0 * height));
  const right = Math.min(width, Math.ceil(box.x1 * width));
  const bottom = Math.min(height, Math.ceil(box.y1 * height));
  if (right - left < 16 || bottom - top < 16) return null;
  return { left, top, width: right - left, height: bottom - top };
}
