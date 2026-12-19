import { FLASH_MIN_HEIGHT, FLASH_MIN_WIDTH } from './limits';

/** A pixel rectangle. */
export type PixelRect = { left: number; top: number; width: number; height: number };
/** A crop as the form sends it: fractions 0 to 1 of the (turned) image, top left origin. */
export type CropFraction = { x: number; y: number; w: number; h: number };

/**
 * The API's own snap for a Flash (`snapCrop` with `FLASH_SHAPE`): the crop clamped inside the image,
 * then made exactly 9:16 (`9k` by `16k`, `k` the whole number that fits) around its own centre and
 * moved back inside. Undefined when the result is under 306x544. The preview draws this rectangle,
 * so the frame the person sees is the frame the server cuts.
 */
export function snapFlashCrop(
  imageWidth: number,
  imageHeight: number,
  crop?: CropFraction,
): PixelRect | undefined {
  const fraction = crop ?? { x: 0, y: 0, w: 1, h: 1 };
  const left = Math.min(Math.max(fraction.x * imageWidth, 0), imageWidth);
  const top = Math.min(Math.max(fraction.y * imageHeight, 0), imageHeight);
  const right = Math.min((fraction.x + fraction.w) * imageWidth, imageWidth);
  const bottom = Math.min((fraction.y + fraction.h) * imageHeight, imageHeight);
  const width = right - left;
  const height = bottom - top;
  const k = Math.floor(Math.min(width / 9, height / 16));
  if (!(k >= 1) || 9 * k < FLASH_MIN_WIDTH || 16 * k < FLASH_MIN_HEIGHT) return undefined;
  const w = 9 * k;
  const h = 16 * k;
  const centreX = left + width / 2;
  const centreY = top + height / 2;
  return {
    width: w,
    height: h,
    left: Math.min(Math.max(Math.round(centreX - w / 2), 0), imageWidth - w),
    top: Math.min(Math.max(Math.round(centreY - h / 2), 0), imageHeight - h),
  };
}
