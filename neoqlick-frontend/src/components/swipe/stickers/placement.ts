import type { CSSProperties } from 'react';

/** Where a sticker sits in its frame: the centre as fractions, turned and scaled about it. */
export function placementStyle(place: {
  x: number;
  y: number;
  scale: number;
  rotation: number;
}): CSSProperties {
  return {
    left: `${place.x * 100}%`,
    top: `${place.y * 100}%`,
    transform: `translate(-50%, -50%) rotate(${place.rotation}turn) scale(${place.scale})`,
    '--inverse-scale': String(1 / place.scale),
  } as CSSProperties;
}
