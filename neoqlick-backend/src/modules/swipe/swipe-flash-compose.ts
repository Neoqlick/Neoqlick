import sharp from 'sharp';
import { boxRect, overlayBoxes, readOverlay, type Overlay } from './swipe-flash-overlay.js';
import { renderFiltered, type FlashFilter } from './swipe-flash-filter.js';
import {
  dHash,
  dHashOf,
  framePipeline,
  planCrop,
  setBits,
  FLASH_SHAPE,
  type CropFraction,
  type ProcessedPhoto,
} from './swipe-image.js';

/** A hash with fewer set bits than this, or more than the upper bound, has no structure to match on. */
export const MIN_HASH_BITS = 12;
export const MAX_HASH_BITS = 52;

/** The mid-grey the overlay is flattened on before it is hashed. */
const GREY = { r: 128, g: 128, b: 128 };

export interface ComposedFlash extends ProcessedPhoto {
  /**
   * Every fingerprint of the final picture that the refused-image rule must also see, never stored:
   * the whole composite (always) and, with an overlay, the overlay flattened on grey and, for each
   * of its boxes, that box of the overlay and the same box of the composite.
   */
  checkHashes: string[];
}

/** Keeps a hash only when it has enough structure to say which image it is. */
const informative = (hash: string): boolean => {
  const bits = setBits(hash);
  return bits >= MIN_HASH_BITS && bits <= MAX_HASH_BITS;
};

/**
 * A Flash from the original: the crop and cap of a photo, then the filter, then the overlay over it,
 * then WebP without metadata. Without a filter or an overlay it is exactly what `processPhoto`
 * makes. `hash` is always the one fingerprint of the whole original, before any crop or edit.
 * Returns 'too-small' for a crop under the minimum and undefined for a file that is no image.
 */
export async function composeFlash(
  input: Buffer,
  crop: CropFraction | undefined,
  filter: FlashFilter,
  overlayBytes: Buffer | null,
): Promise<ComposedFlash | 'too-small' | undefined> {
  const plan = await planCrop(input, crop, FLASH_SHAPE);
  if (!plan || plan === 'too-small') return plan;
  // The original is judged first: a bad original answers its own error before the overlay is read.
  // A refused overlay throws `OVERLAY_INVALID` out of here.
  const overlay = overlayBytes ? await readOverlay(overlayBytes) : null;
  try {
    let data: Buffer;
    let width: number;
    let height: number;
    if (filter === 'NONE' && !overlay) {
      const out = await framePipeline(plan, FLASH_SHAPE)
        .webp({ quality: 82 })
        .toBuffer({ resolveWithObject: true });
      data = out.data;
      width = out.info.width;
      height = out.info.height;
    } else {
      // Raw and lossless between the steps: the filter and the overlay are not compressed twice.
      const frame = await framePipeline(plan, FLASH_SHAPE)
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const raw = { width: frame.info.width, height: frame.info.height, channels: 3 as const };
      const filtered = await renderFiltered(sharp(frame.data, { raw }), filter);
      let image = sharp(filtered.data, {
        raw: { width: filtered.width, height: filtered.height, channels: 3 },
      });
      if (overlay) {
        const layer = await sharp(overlay.rgba, {
          raw: { width: overlay.width, height: overlay.height, channels: 4 },
        })
          .resize(filtered.width, filtered.height, { fit: 'fill' })
          .raw()
          .toBuffer({ resolveWithObject: true });
        image = image.composite([
          {
            input: layer.data,
            raw: { width: layer.info.width, height: layer.info.height, channels: 4 },
            left: 0,
            top: 0,
            blend: 'over',
          },
        ]);
      }
      const out = await image.webp({ quality: 82 }).toBuffer({ resolveWithObject: true });
      data = out.data;
      width = out.info.width;
      height = out.info.height;
    }
    const checkHashes = await transientHashes(data, overlay);
    return { data, width, height, hash: plan.hash, checkHashes };
  } catch {
    return undefined;
  }
}

/** The fingerprints to check, besides the original's. Computed in memory and thrown away. */
async function transientHashes(composite: Buffer, overlay: Overlay | null): Promise<string[]> {
  // The whole final picture, always: a blocked image placed in a larger canvas and cropped is the
  // same picture here whether or not an overlay is sent.
  const hashes: string[] = [await dHash(composite)];
  if (!overlay) return hashes;
  const boxes = await overlayBoxes(overlay);
  if (boxes.length === 0) return hashes;
  const flat = await sharp(overlay.rgba, {
    raw: { width: overlay.width, height: overlay.height, channels: 4 },
  })
    .flatten({ background: GREY })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const flatRaw = {
    width: flat.info.width,
    height: flat.info.height,
    channels: flat.info.channels,
  };
  const picture = await sharp(composite).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const pictureRaw = {
    width: picture.info.width,
    height: picture.info.height,
    channels: picture.info.channels,
  };
  const extra: string[] = [await dHashOf(sharp(flat.data, { raw: flatRaw }))];
  for (const box of boxes) {
    const own = boxRect(box, flatRaw.width, flatRaw.height);
    if (own) extra.push(await dHashOf(sharp(flat.data, { raw: flatRaw }).extract(own)));
    const final = boxRect(box, pictureRaw.width, pictureRaw.height);
    if (final) extra.push(await dHashOf(sharp(picture.data, { raw: pictureRaw }).extract(final)));
  }
  for (const hash of extra) if (informative(hash)) hashes.push(hash);
  return [...new Set(hashes)];
}
