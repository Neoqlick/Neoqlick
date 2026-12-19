import { JPEG_QUALITIES, PHOTO_MAX_BYTES, PICK_MAX_BYTES } from './limits';
import { planShrink, type Size } from './photo';
import { FLASH_CROP, isTooSmall } from '@/lib/photo-crop';

/** A photo ready to send and to edit: a JPEG under budget, turned the right way up, with no metadata. */
export type PreparedPhoto = {
  blob: Blob;
  url: string;
  image: HTMLImageElement;
  size: Size;
};

export type PhotoFailure = 'unreadable' | 'tooSmall' | 'tooBig' | 'video';

export class PhotoError extends Error {
  constructor(readonly reason: PhotoFailure) {
    super(reason);
  }
}

const toBlob = (canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> =>
  new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));

/** Loads a picture from an address and waits until it is decoded. */
export async function loadImage(url: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.decoding = 'async';
  image.src = url;
  try {
    await image.decode();
  } catch {
    throw new PhotoError('unreadable');
  }
  return image;
}

/**
 * Draws a source (a decoded image or a video frame) on a canvas of `size`, mirrored or not, and
 * encodes it as JPEG, stepping the quality and then the size down until it fits `PHOTO_MAX_BYTES`.
 * Drawing it on a canvas leaves the camera's EXIF and location behind.
 */
export async function encodeJpeg(
  source: CanvasImageSource,
  size: Size,
  mirror: boolean,
): Promise<{ blob: Blob; size: Size }> {
  let current = size;
  for (let round = 0; round < 4; round += 1) {
    const canvas = document.createElement('canvas');
    canvas.width = current.width;
    canvas.height = current.height;
    const context = canvas.getContext('2d');
    if (!context) throw new PhotoError('unreadable');
    // A JPEG has no alpha: a transparent picture is flattened on black.
    context.fillStyle = '#000';
    context.fillRect(0, 0, current.width, current.height);
    if (mirror) {
      context.translate(current.width, 0);
      context.scale(-1, 1);
    }
    context.drawImage(source, 0, 0, current.width, current.height);
    for (const quality of JPEG_QUALITIES) {
      const blob = await toBlob(canvas, quality);
      if (blob && blob.size <= PHOTO_MAX_BYTES) {
        // Free the canvas memory at once (iOS keeps it otherwise).
        canvas.width = 0;
        canvas.height = 0;
        return { blob, size: current };
      }
    }
    canvas.width = 0;
    canvas.height = 0;
    current = {
      width: Math.max(1, Math.round(current.width * 0.8)),
      height: Math.max(1, Math.round(current.height * 0.8)),
    };
  }
  throw new PhotoError('tooBig');
}

/** Turns a chosen file (or a captured Blob) into a prepared photo. */
export async function preparePhoto(file: Blob, mirror = false): Promise<PreparedPhoto> {
  if (file.type.startsWith('video/')) throw new PhotoError('video');
  if (file.size > PICK_MAX_BYTES) throw new PhotoError('tooBig');
  const sourceUrl = URL.createObjectURL(file);
  try {
    const source = await loadImage(sourceUrl);
    // The turned size (EXIF applied) is known from the image, without a second decode.
    const natural = { width: source.naturalWidth, height: source.naturalHeight };
    if (natural.width < 1 || natural.height < 1) throw new PhotoError('unreadable');
    const plan = planShrink(natural);
    if (plan.tooSmall || isTooSmall(plan.size, plan.size, FLASH_CROP))
      throw new PhotoError('tooSmall');
    const { blob, size } = await encodeJpeg(source, plan.size, mirror);
    const url = URL.createObjectURL(blob);
    try {
      return { blob, url, image: await loadImage(url), size };
    } catch (error) {
      URL.revokeObjectURL(url);
      throw error;
    }
  } finally {
    URL.revokeObjectURL(sourceUrl);
  }
}

/** Frees a prepared photo's address. */
export function releasePhoto(photo: PreparedPhoto | null): void {
  if (photo) URL.revokeObjectURL(photo.url);
}

/** Reads back a 16x16 area of a known colour: false where the browser alters canvas readback. */
export function readbackWorks(): boolean {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 16;
    canvas.height = 16;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return false;
    context.fillStyle = 'rgb(120, 60, 200)';
    context.fillRect(0, 0, 16, 16);
    const data = context.getImageData(0, 0, 16, 16).data;
    return readbackIsExact(data, [120, 60, 200]);
  } catch {
    return false;
  }
}

/** The judge of that test: the mean of each channel within 2 of what was drawn, alpha opaque. */
export function readbackIsExact(
  data: Uint8ClampedArray | number[],
  colour: [number, number, number],
): boolean {
  if (data.length !== 16 * 16 * 4) return false;
  const sums = [0, 0, 0, 0];
  for (let i = 0; i < data.length; i += 4) {
    for (let c = 0; c < 4; c += 1) sums[c]! += data[i + c]!;
  }
  const mean = sums.map((sum) => sum / 256);
  return (
    Math.abs(mean[0]! - colour[0]) <= 2 &&
    Math.abs(mean[1]! - colour[1]) <= 2 &&
    Math.abs(mean[2]! - colour[2]) <= 2 &&
    mean[3]! >= 253
  );
}

/** A JPEG the camera already made (shrunk, mirrored as previewed): only its size and an image to draw. */
export async function adoptPhoto(blob: Blob): Promise<PreparedPhoto> {
  const url = URL.createObjectURL(blob);
  try {
    const image = await loadImage(url);
    const size = { width: image.naturalWidth, height: image.naturalHeight };
    if (isTooSmall(size, size, FLASH_CROP)) throw new PhotoError('tooSmall');
    return { blob, url, image, size };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}
