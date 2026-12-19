import sharp, { type Sharp } from 'sharp';
import { detectImageType } from '../../common/storage/image-type.js';
import { COVER_SIZE, coverRect } from './swipe-archive.rules.js';

/** Longest side of a stored photo, in pixels. */
export const MAX_SIDE = 1600;
/** Hashes this close (differing bits of 64) are taken as the same image. */
export const SAME_IMAGE_DISTANCE = 6;
/** Images larger than this many pixels are refused before decoding (decompression bombs). */
const MAX_INPUT_PIXELS = 50_000_000;

export interface ProcessedImage {
  /** WebP, without any metadata (EXIF, location, camera). */
  data: Buffer;
  width: number;
  height: number;
  /** dHash of the image, 16 hex digits. */
  hash: string;
}

/**
 * Re-encodes an uploaded photo: the orientation is applied, it is resized to at most MAX_SIDE and
 * saved as WebP, which drops every metadata field. Returns undefined for anything that isn't a
 * PNG, JPEG or WebP image that can be decoded.
 */
export async function processImage(input: Buffer): Promise<ProcessedImage | undefined> {
  const type = detectImageType(input);
  if (type !== 'png' && type !== 'jpg' && type !== 'webp') return undefined;
  try {
    const { data, info } = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS })
      .rotate()
      .resize(MAX_SIDE, MAX_SIDE, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height, hash: await dHash(data) };
  } catch {
    return undefined;
  }
}

/** A stored profile photo is exactly 3:4 (width:height), at most this many pixels wide... */
export const PHOTO_MAX_WIDTH = 1200;
/** ...and this many tall. */
export const PHOTO_MAX_HEIGHT = 1600;
/** A crop smaller than this is refused: the photo would be too small to show. */
export const PHOTO_MIN_WIDTH = 300;
export const PHOTO_MIN_HEIGHT = 400;

/**
 * The frame an upload is cropped to: the ratio as two whole numbers (width 3k, height 4k pixels),
 * the most it is stored at (never enlarged) and the least a crop may be.
 */
export interface CropShape {
  ratioWidth: number;
  ratioHeight: number;
  maxWidth: number;
  maxHeight: number;
  minWidth: number;
  minHeight: number;
}

/** Profile and album photos: 3:4, at most 1200x1600, at least 300x400. */
export const PHOTO_SHAPE: CropShape = {
  ratioWidth: 3,
  ratioHeight: 4,
  maxWidth: PHOTO_MAX_WIDTH,
  maxHeight: PHOTO_MAX_HEIGHT,
  minWidth: PHOTO_MIN_WIDTH,
  minHeight: PHOTO_MIN_HEIGHT,
};

/** Flashes: 9:16 like a story, at most 1080x1920, at least 306x544: the least exact 9:16 that is 300 wide. */
export const FLASH_SHAPE: CropShape = {
  ratioWidth: 9,
  ratioHeight: 16,
  maxWidth: 1080,
  maxHeight: 1920,
  minWidth: 306,
  minHeight: 544,
};

/** A crop as the website sends it: fractions 0 to 1 of the rotated image, top left origin. */
export interface CropFraction {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A rectangle of pixels. */
export interface PixelRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * The pixel rectangle that a crop (or, without one, the whole image) becomes: clamped inside the
 * image, then snapped to exactly 3:4 (width 3k, height 4k) around its own centre, the longer side
 * shrunk, and moved back inside the image. Undefined when it is smaller than 300x400 px.
 */
export function snapCrop(
  imageWidth: number,
  imageHeight: number,
  crop?: CropFraction,
  shape: CropShape = PHOTO_SHAPE,
): PixelRect | undefined {
  const fraction = crop ?? { x: 0, y: 0, w: 1, h: 1 };
  const left = Math.min(Math.max(fraction.x * imageWidth, 0), imageWidth);
  const top = Math.min(Math.max(fraction.y * imageHeight, 0), imageHeight);
  const right = Math.min((fraction.x + fraction.w) * imageWidth, imageWidth);
  const bottom = Math.min((fraction.y + fraction.h) * imageHeight, imageHeight);
  const width = right - left;
  const height = bottom - top;
  const k = Math.floor(Math.min(width / shape.ratioWidth, height / shape.ratioHeight));
  if (
    !(k >= 1) ||
    shape.ratioWidth * k < shape.minWidth ||
    shape.ratioHeight * k < shape.minHeight
  ) {
    return undefined;
  }
  const snapped = { width: shape.ratioWidth * k, height: shape.ratioHeight * k };
  const centreX = left + width / 2;
  const centreY = top + height / 2;
  return {
    ...snapped,
    left: Math.min(
      Math.max(Math.round(centreX - snapped.width / 2), 0),
      imageWidth - snapped.width,
    ),
    top: Math.min(
      Math.max(Math.round(centreY - snapped.height / 2), 0),
      imageHeight - snapped.height,
    ),
  };
}

/**
 * A processed profile photo or Flash. Its `hash` is the fingerprint of the WHOLE uploaded image (rotated,
 * before the crop), the one fingerprint that is stored: whatever framing of an image is uploaded,
 * it is the same image to the refused-image rule, the blocks, the copies and the Flash checks.
 */
export type ProcessedPhoto = ProcessedImage;

/**
 * A profile photo (3:4, at most 1200x1600) or, with `FLASH_SHAPE`, a Flash (9:16, at most
 * 1080x1920): orientation applied, cropped to exactly that ratio (see `snapCrop`), never
 * enlarged, WebP without metadata. Returns undefined for anything that isn't a decodable PNG, JPEG
 * or WebP image, and 'too-small' when the crop sent with it is under the shape's minimum.
 */
export async function processPhoto(
  input: Buffer,
  crop?: CropFraction,
  shape: CropShape = PHOTO_SHAPE,
): Promise<ProcessedPhoto | 'too-small' | undefined> {
  const plan = await planCrop(input, crop, shape);
  if (!plan || plan === 'too-small') return plan;
  try {
    const { data, info } = await framePipeline(plan, shape)
      .webp({ quality: 82 })
      .toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height, hash: plan.hash };
  } catch {
    return undefined;
  }
}

/** What a crop of an upload comes to: the pixel rectangle, the one fingerprint and the decoder. */
export interface CropPlan {
  rect: PixelRect;
  /** The fingerprint of the whole uploaded image (rotated, before the crop). */
  hash: string;
  source: () => Sharp;
}

/**
 * The first half of `processPhoto`, shared with the Flash composer: the format check, the size after
 * the rotation, the crop snapped to the shape and the one fingerprint of the whole image. Undefined
 * for anything that isn't a decodable PNG, JPEG or WebP image, 'too-small' for a crop under the
 * shape's minimum.
 */
export async function planCrop(
  input: Buffer,
  crop: CropFraction | undefined,
  shape: CropShape,
): Promise<CropPlan | 'too-small' | undefined> {
  const type = detectImageType(input);
  if (type !== 'png' && type !== 'jpg' && type !== 'webp') return undefined;
  try {
    const source = () => sharp(input, { limitInputPixels: MAX_INPUT_PIXELS });
    // The size after the rotation: a sideways orientation (5 to 8) swaps width and height.
    const meta = await source().metadata();
    const sideways = (meta.orientation ?? 1) >= 5;
    const imageWidth = (sideways ? meta.height : meta.width) ?? 0;
    const imageHeight = (sideways ? meta.width : meta.height) ?? 0;
    if (imageWidth < 1 || imageHeight < 1) return undefined;
    const rect = snapCrop(imageWidth, imageHeight, crop, shape);
    // A crop the website sent is too small to use; an image that is small on its own (an old
    // website sends none) is just not a usable photo.
    if (!rect) return crop ? 'too-small' : undefined;
    // The fingerprint of the whole image, taken exactly as `processImage` and a Flash take it (of
    // the re-encoded whole image), so a photo, a Flash and an old photo of the same image match.
    const whole = await processImage(input);
    if (!whole) return undefined;
    return { rect, hash: whole.hash, source };
  } catch {
    return undefined;
  }
}

/** The cropped, capped frame of a plan, not yet encoded. */
export function framePipeline(plan: CropPlan, shape: CropShape): Sharp {
  let pipeline = plan.source().rotate().extract(plan.rect);
  if (plan.rect.width > shape.maxWidth) {
    pipeline = pipeline.resize(shape.maxWidth, shape.maxHeight, { fit: 'fill' });
  }
  return pipeline;
}

/**
 * Difference hash: the image as 9×8 greys, one bit per pixel brighter than its right neighbour.
 * Survives resizing and re-compression, so a removed image uploaded again is recognised.
 */
export function dHash(image: Buffer): Promise<string> {
  return hashPixels(sharp(image));
}

/** The same fingerprint of a pipeline that is not encoded (a crop of raw pixels). */
export function dHashOf(image: Sharp): Promise<string> {
  return hashPixels(image);
}

/** How many of the 64 bits are set: a hash with almost none or almost all has no structure to match on. */
export function setBits(hash: string): number {
  let value = BigInt(`0x${hash}`);
  let bits = 0;
  while (value > 0n) {
    bits += Number(value & 1n);
    value >>= 1n;
  }
  return bits;
}

async function hashPixels(image: Sharp): Promise<string> {
  const pixels = await image.greyscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer();
  let hash = 0n;
  for (let row = 0; row < 8; row += 1) {
    for (let col = 0; col < 8; col += 1) {
      const left = pixels[row * 9 + col] ?? 0;
      const right = pixels[row * 9 + col + 1] ?? 0;
      hash = (hash << 1n) | (left > right ? 1n : 0n);
    }
  }
  return hash.toString(16).padStart(16, '0');
}

/** Bits that differ between two hashes. */
export function hashDistance(a: string, b: string): number {
  let value = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let bits = 0;
  while (value > 0n) {
    bits += Number(value & 1n);
    value >>= 1n;
  }
  return bits;
}

/** Whether two hashes are the same image. */
export function isSameImage(a: string, b: string): boolean {
  return hashDistance(a, b) <= SAME_IMAGE_DISTANCE;
}

/** Whether `hash` looks like one of `blocked`. */
export function isBlockedImage(hash: string, blocked: readonly string[]): boolean {
  return blocked.some((other) => isSameImage(hash, other));
}

/**
 * A Destacado's cover from a stored Flash: a square crop of the stored picture made a 400x400 WebP,
 * with no mark burned in. 'too-small' when the square is under `COVER_MIN_SIDE` pixels; undefined
 * for a file that is not an image.
 */
export async function makeCover(
  stored: Buffer,
  crop: { x: number; y: number; w: number; h: number },
): Promise<Buffer | 'too-small' | undefined> {
  try {
    const { width, height } = await sharp(stored).metadata();
    if (!width || !height) return undefined;
    const rect = coverRect(crop, width, height);
    if (rect === 'too-small') return 'too-small';
    return await sharp(stored)
      .extract({ left: rect.left, top: rect.top, width: rect.side, height: rect.side })
      .resize(COVER_SIZE, COVER_SIZE, { fit: 'fill' })
      .webp({ quality: 82 })
      .toBuffer();
  } catch {
    return undefined;
  }
}
