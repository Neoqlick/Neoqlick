import { CROP_MARGIN } from '@/lib/photo-crop';
import { FLASH_MIN_HEIGHT, PHOTO_LONG_SIDE, PHOTO_LONG_SIDE_GUARD } from './limits';

export type Size = { width: number; height: number };

/** The height of the biggest 9:16 window on a picture: what the crop has to work with. */
const windowHeight = (size: Size) => Math.min(size.height, (size.width * 16) / 9);
const NEEDED = FLASH_MIN_HEIGHT * CROP_MARGIN;

function scaled(source: Size, scale: number): Size {
  return {
    width: Math.max(1, Math.round(source.width * scale)),
    height: Math.max(1, Math.round(source.height * scale)),
  };
}

/**
 * The size a photo is shrunk to before it is sent: at most 2560 px on the long side, never larger
 * than it is. A very wide or tall picture (a 12000x2000 panorama would be 2560x427, under the API's
 * 544 minimum) keeps the short side its 9:16 crop needs, so its long side may go past 2560, up to a
 * guard. `tooSmall` when even the source has no crop of the minimum size.
 */
export function planShrink(source: Size): { size: Size; tooSmall: boolean } {
  const long = Math.max(source.width, source.height);
  const base = scaled(source, Math.min(1, PHOTO_LONG_SIDE / long));
  if (windowHeight(base) >= NEEDED) return { size: base, tooSmall: false };
  const own = windowHeight(source);
  if (own < NEEDED) return { size: base, tooSmall: true };
  const guard = Math.min(1, PHOTO_LONG_SIDE_GUARD / long);
  const wanted = Math.max(Math.min(1, PHOTO_LONG_SIDE / long), NEEDED / own);
  const size = scaled(source, Math.min(wanted, guard));
  return { size, tooSmall: windowHeight(size) < NEEDED };
}
