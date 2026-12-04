import type { CSSProperties } from 'react';

/**
 * The style of a frame that shows one photo whole, with no bars: the frame takes the photo's own
 * proportion (so the photo fills it and nothing is cropped: the burned-in watermark stays whole),
 * and a photo taller than `maxHeight` is narrowed instead of letterboxed (the width is capped at
 * `maxHeight` times the photo's ratio). The frame centres itself with `margin-inline: auto` in CSS.
 *
 * `maxHeight` is any CSS length, a `var()` included (for example `var(--x, 70dvh)`).
 */
export function photoFrame(width: number, height: number, maxHeight: string): CSSProperties {
  return {
    aspectRatio: `${width} / ${height}`,
    width: `min(100%, calc(${maxHeight} * ${width} / ${height}))`,
  };
}
