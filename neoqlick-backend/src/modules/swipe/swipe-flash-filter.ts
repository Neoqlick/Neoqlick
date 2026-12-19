import { BadRequestException } from '@nestjs/common';
import type { Sharp } from 'sharp';

/** The seven filters of the composer; the server applies them and is the reference. */
export const FLASH_FILTERS = ['NONE', 'WARM', 'COOL', 'MONO', 'FADE', 'VIVID', 'NOIR'] as const;
export type FlashFilter = (typeof FLASH_FILTERS)[number];

export const FILTER_INVALID = 'FILTER_INVALID';

/** The filter of a publish: absent or empty is `NONE`; anything but one of the seven is 400. */
export function parseFilter(value: unknown): FlashFilter {
  if (value === undefined || value === '') return 'NONE';
  if (typeof value === 'string' && (FLASH_FILTERS as readonly string[]).includes(value)) {
    return value as FlashFilter;
  }
  throw new BadRequestException({ message: 'Unknown filter', code: FILTER_INVALID });
}

/**
 * The recipe of each filter, in one place. Colour filters work on the RGB channels of a frame that
 * is raw and lossless at this point; the greys come out with one channel, which `renderFiltered`
 * spreads back to three. The greys use the same greyscale as the fingerprint, so a filtered
 * picture keeps its hash.
 *
 * The order of the calls in a chain does not decide the order of the operations: sharp applies
 * them in a fixed order, greyscale, then recomb, then modulate, then linear, whatever the chain
 * says. What each recipe really does, in that order:
 * - WARM and COOL: the recomb alone (red up and blue down, or the reverse).
 * - MONO: the greyscale alone.
 * - FADE: the saturation drops (modulate) first, then the levels are lifted and flattened
 *   (linear). Written the other way round in the chain, but run in this order.
 * - VIVID: the saturation rises (modulate), then the levels are stretched (linear).
 * - NOIR: the greyscale, then the stretch (linear) that darkens it.
 */
export function applyFilter(image: Sharp, filter: FlashFilter): Sharp {
  switch (filter) {
    case 'NONE':
      return image;
    case 'WARM':
      return image.recomb([
        [1.1, 0, 0],
        [0, 1, 0],
        [0, 0, 0.84],
      ]);
    case 'COOL':
      return image.recomb([
        [0.86, 0, 0],
        [0, 1, 0],
        [0, 0, 1.12],
      ]);
    case 'MONO':
      return image.greyscale();
    case 'FADE':
      return image.linear(0.78, 34).modulate({ saturation: 0.78 });
    case 'VIVID':
      return image.modulate({ saturation: 1.45 }).linear(1.08, -10);
    case 'NOIR':
      return image.greyscale().linear(1.35, -38);
  }
}

/** The filtered frame as raw pixels, always three channels (a grey is spread over red, green and blue). */
export async function renderFiltered(
  image: Sharp,
  filter: FlashFilter,
): Promise<{ data: Buffer; width: number; height: number }> {
  const out = await applyFilter(image, filter).raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = out.info;
  if (channels === 3) return { data: out.data, width, height };
  if (channels !== 1) throw new Error(`Unexpected ${channels} channels`);
  const data = Buffer.alloc(width * height * 3);
  for (let i = 0; i < out.data.length; i += 1) {
    const grey = out.data[i] as number;
    data[i * 3] = grey;
    data[i * 3 + 1] = grey;
    data[i * 3 + 2] = grey;
  }
  return { data, width, height };
}
