/** Pure rules of the full-screen Live layer: how the video fits, and what the keyboard covers. */

/**
 * How a Live's video sits in its frame. A vertical source covers it (cropped at the edges, never
 * stretched), and so does a square one; a horizontal one is shown whole on the dark background.
 * Before the size is known (0 by 0) it covers.
 */
export function liveFit(videoWidth: number, videoHeight: number): 'cover' | 'contain' {
  return videoWidth > 0 && videoHeight > 0 && videoWidth > videoHeight * 1.2 ? 'contain' : 'cover';
}

/** How long a picture must stay horizontal on an upright phone before its camera is opened again. */
export const UPRIGHT_SETTLE_MS = 500;

/** A phone held upright, by its window. */
export function heldUpright(screenWidth: number, screenHeight: number): boolean {
  return screenHeight > screenWidth && screenWidth < 600;
}

/**
 * Whether the host's own camera has to be asked again with its sides swapped: the picture came
 * horizontal while the phone is held upright. A computer's window is wider than it is tall, or
 * wide enough to be one, and keeps its horizontal camera.
 */
export function needsSwap(
  videoWidth: number,
  videoHeight: number,
  screenWidth: number,
  screenHeight: number,
): boolean {
  return videoWidth >= videoHeight && videoHeight > 0 && heldUpright(screenWidth, screenHeight);
}

/** Less than this is a browser bar moving, not a keyboard. */
export const KEYBOARD_MIN_PX = 120;

export type VisibleArea = {
  /** What the visible part of the screen leaves out at the top and at the bottom, in pixels. */
  top: number;
  bottom: number;
  keyboard: boolean;
};

/**
 * The part of the layer a person sees while the keyboard is open. A pinch zoom also shrinks the
 * visual viewport, but it must not squeeze the controls into what was zoomed: it counts as nothing.
 */
export function visibleArea(
  layerBottom: number,
  viewport: { offsetTop: number; height: number; scale: number },
): VisibleArea {
  if (viewport.scale > 1.05) return { top: 0, bottom: 0, keyboard: false };
  const bottom = Math.max(0, Math.round(layerBottom - viewport.offsetTop - viewport.height));
  return {
    top: Math.max(0, Math.round(viewport.offsetTop)),
    bottom,
    keyboard: bottom >= KEYBOARD_MIN_PX,
  };
}
