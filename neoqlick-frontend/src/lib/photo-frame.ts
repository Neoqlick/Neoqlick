import type { CSSProperties } from 'react';

/**
 * The style of a frame of a given proportion (Swipe's photos are 3:4, cropped by the person at
 * upload; an older photo of another shape is cropped from the centre by `object-fit: cover`), with
 * no bars: a frame taller than `maxHeight` is narrowed instead of letterboxed (the width is capped
 * at `maxHeight` times the ratio). The frame centres itself with `margin-inline: auto` in CSS.
 *
 * `maxHeight` is any CSS length, a `var()` included (for example `var(--x, 70dvh)`).
 */
export function photoFrame(width: number, height: number, maxHeight: string): CSSProperties {
  return {
    aspectRatio: `${width} / ${height}`,
    width: `min(100%, calc(${maxHeight} * ${width} / ${height}))`,
  };
}
