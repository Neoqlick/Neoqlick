import { snapFlashCrop, type CropFraction } from './crop';
import { applyFilterToPixels, type FlashFilter } from './filters';

/**
 * Draws the frame of the Flash (the 9:16 window of the crop the server will cut) on a canvas, with
 * the filter applied per pixel when the browser lets pixels be read back. Returns false when it
 * could not read them: the caller then shows the unfiltered frame under a rough CSS filter.
 */
export function drawFrame(
  canvas: HTMLCanvasElement,
  image: HTMLImageElement,
  crop: CropFraction,
  filter: FlashFilter,
  readable: boolean,
): boolean {
  const rect = snapFlashCrop(image.naturalWidth, image.naturalHeight, crop);
  const context = canvas.getContext('2d', { willReadFrequently: filter !== 'NONE' });
  if (!rect || !context) return true;
  context.drawImage(
    image,
    rect.left,
    rect.top,
    rect.width,
    rect.height,
    0,
    0,
    canvas.width,
    canvas.height,
  );
  if (filter === 'NONE') return true;
  if (!readable) return false;
  try {
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    applyFilterToPixels(pixels.data, filter);
    context.putImageData(pixels, 0, 0);
    return true;
  } catch {
    return false;
  }
}

/** The width of the working canvas: the frame in device pixels, at most the export's 1080. */
export function workingWidth(cssWidth: number, ratio: number): number {
  return Math.max(2, Math.min(1080, Math.round(cssWidth * Math.max(1, ratio))));
}
