import sharp from 'sharp';
import { outputSize, type VideoSize, type VideoWindow } from '../../common/media/video-filters.js';
import type { VideoInfo } from '../../common/media/video-info.js';
import { posterTime, type VideoContainer } from '../../common/media/video-probe.js';
import type { VideoTools } from '../../common/media/video-tools.js';
import { composeFlash } from './swipe-flash-compose.js';
import {
  FLASH_SHAPE,
  PHOTO_SHAPE,
  processImage,
  processPhoto,
  snapCrop,
  type CropFraction,
  type CropShape,
} from './swipe-image.js';

/** Where a video goes: a profile (3:4, up to 720x960) or a Flash (9:16, up to 720x1280). */
export interface VideoShape {
  /** The unit of a window: the ratio times two, so both sides are even (`yuv420p` halves the chroma). */
  crop: CropShape;
  /** The shape of the cover, which is an image of the same ratio. */
  cover: CropShape;
  maxWidth: number;
  maxHeight: number;
}

/** Profile videos: windows of 6k x 8k pixels, at least 300x400, stored at most 720x960. */
export const PROFILE_VIDEO: VideoShape = {
  crop: {
    ratioWidth: 6,
    ratioHeight: 8,
    maxWidth: 720,
    maxHeight: 960,
    minWidth: PHOTO_SHAPE.minWidth,
    minHeight: PHOTO_SHAPE.minHeight,
  },
  cover: PHOTO_SHAPE,
  maxWidth: 720,
  maxHeight: 960,
};

/** Flash videos: windows of 18k x 32k pixels, at least 306x544, stored at most 720x1280. */
export const FLASH_VIDEO: VideoShape = {
  crop: {
    ratioWidth: 18,
    ratioHeight: 32,
    maxWidth: 720,
    maxHeight: 1280,
    minWidth: FLASH_SHAPE.minWidth,
    minHeight: FLASH_SHAPE.minHeight,
  },
  cover: FLASH_SHAPE,
  maxWidth: 720,
  maxHeight: 1280,
};

/** A frame whose luminance varies less than this (out of 255) is a fade or a black frame. */
export const UNIFORM_DEVIATION = 8;
/** The side the fingerprinted frame is reduced to fit, before anything else is done to it. */
const FRAME_SIDE = 720;

/**
 * The window of the display frame that a crop becomes: snapped to the exact ratio in units of
 * 6x8 (or 18x32) pixels, centred on the crop, moved back inside the frame, with **even offsets**
 * too. Without a crop, the largest centred window. Undefined when it is under the shape's minimum.
 */
export function snapVideoCrop(
  displayWidth: number,
  displayHeight: number,
  crop: CropFraction | undefined,
  shape: VideoShape,
): VideoWindow | undefined {
  const rect = snapCrop(displayWidth, displayHeight, crop, shape.crop);
  if (!rect) return undefined;
  // Rounded down, so the window stays inside the frame.
  return { ...rect, left: rect.left - (rect.left % 2), top: rect.top - (rect.top % 2) };
}

/** The standard deviation of the luminance of a frame, measured at a fixed 64x64. */
export async function lumaDeviation(frame: Buffer): Promise<number> {
  const pixels = await sharp(frame).greyscale().resize(64, 64, { fit: 'fill' }).raw().toBuffer();
  let sum = 0;
  for (const value of pixels) sum += value;
  const mean = sum / pixels.length;
  let squares = 0;
  for (const value of pixels) squares += (value - mean) ** 2;
  return Math.sqrt(squares / pixels.length);
}

/** What the request decides before it answers, and what the transcode and the cover need later. */
export interface VideoPlan {
  info: VideoInfo;
  container: VideoContainer;
  /** The window of the display frame, and the size it is written at. */
  window: VideoWindow;
  size: VideoSize;
  /** The second of the frame that is fingerprinted and is the cover: written next to the file. */
  frameTime: number;
  /** The one fingerprint: of the whole frame at `frameTime`, before the crop. */
  hash: string;
}

export type PlanFailure = 'too-small' | 'unreadable';

/**
 * Plans a video: the window, and the one fingerprint. The fingerprint is of the WHOLE frame
 * (turned, with square pixels, tone-mapped if it is HDR, reduced to fit 720 px), never the window, so
 * a video uploaded again with another crop is the same image. A uniform frame (a fade-in, a black
 * frame) is replaced by the middle one, which is taken anyway; a video of two seconds or less has no
 * second try.
 */
export async function planVideo(
  tools: VideoTools,
  input: {
    path: string;
    container: VideoContainer;
    info: VideoInfo;
    crop: CropFraction | undefined;
    shape: VideoShape;
  },
): Promise<VideoPlan | PlanFailure> {
  const { info, shape } = input;
  const window = snapVideoCrop(info.displayWidth, info.displayHeight, input.crop, shape);
  if (!window) return input.crop ? 'too-small' : 'unreadable';
  const whole = (at: number) =>
    tools.frame({
      path: input.path,
      container: input.container,
      info,
      at,
      reduceTo: FRAME_SIDE,
    });
  let frameTime = posterTime(info.duration);
  let frame = await whole(frameTime);
  if (!frame) return 'unreadable';
  const middle = info.duration / 2;
  if (middle !== frameTime && (await lumaDeviation(frame)) < UNIFORM_DEVIATION) {
    const second = await whole(middle);
    if (second) {
      frame = second;
      frameTime = middle;
    }
  }
  const processed = await processImage(frame);
  if (!processed) return 'unreadable';
  return {
    info,
    container: input.container,
    window,
    size: outputSize(window, shape.maxWidth, shape.maxHeight),
    frameTime,
    hash: processed.hash,
  };
}

export interface VideoCover {
  /** WebP, no metadata. */
  data: Buffer;
  width: number;
  height: number;
  /** The fingerprints of the final picture that the refused-image rule must also see (a Flash's layers). */
  checkHashes: string[];
}

/**
 * The cover: the chosen frame cropped to the window and resized to the video's size, and, for a
 * Flash with layers, the overlay over it (as for a photo). Null when the frame cannot be read.
 * A bad overlay throws `OVERLAY_INVALID`.
 */
export async function makeVideoCover(
  tools: VideoTools,
  plan: VideoPlan,
  input: { path: string; shape: VideoShape; overlay: Buffer | null },
): Promise<VideoCover | null> {
  const frame = await tools.frame({
    path: input.path,
    container: plan.container,
    info: plan.info,
    at: plan.frameTime,
    crop: { window: plan.window, size: plan.size },
  });
  if (!frame) return null;
  if (input.shape === FLASH_VIDEO) {
    const composed = await composeFlash(frame, undefined, 'NONE', input.overlay);
    if (!composed || composed === 'too-small') return null;
    return {
      data: composed.data,
      width: composed.width,
      height: composed.height,
      checkHashes: composed.checkHashes,
    };
  }
  const processed = await processPhoto(frame, undefined, PHOTO_SHAPE);
  if (!processed || processed === 'too-small') return null;
  return {
    data: processed.data,
    width: processed.width,
    height: processed.height,
    checkHashes: [],
  };
}
