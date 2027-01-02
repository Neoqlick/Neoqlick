import { bakedOf, type BakedElement, type FlashElement } from './elements';
import { meterOf, type Meter } from './coverage';
import { OVERLAY_MAX_BYTES, OVERLAY_WIDTH } from './limits';
import type { Stroke } from './strokes';

/** What the overlay of a Flash comes to when it is drawn to be sent. */
export type OverlayResult =
  /** Nothing is drawn: no `overlay` part. */
  | { kind: 'none' }
  | { kind: 'ok'; blob: Blob; meter: Meter }
  /** More than the limit is covered: nothing is sent. */
  | { kind: 'over'; meter: Meter }
  /** The PNG is over what the request may carry. */
  | { kind: 'tooBig'; meter: Meter; bytes: number }
  /** The browser could not draw it, read it back or encode it. */
  | { kind: 'failed' };

/** The browser's part of drawing, so the decisions are tested without a canvas. */
export type OverlayEnv = {
  /** Waits for the faces to load; a false answer means some did not (the fallback is used). */
  load(elements: readonly BakedElement[]): Promise<boolean>;
  /**
   * Draws at this width, the strokes under the elements, and answers the covered and total pixels,
   * or null when it cannot.
   */
  draw(
    elements: readonly BakedElement[],
    width: number,
    strokes?: readonly Stroke[],
  ): { covered: number; total: number; png(): Promise<Blob | null> } | null;
};

/**
 * Draws the overlay at the full size and decides what to do with it: nothing to send, send it,
 * or stop (over the website's limit, or a PNG too big). The request carries no overlay when there
 * is no baked element (text, emoji, time) and no stroke: the interactive stickers are not in it.
 */
export async function renderOverlay(
  all: readonly FlashElement[],
  env: OverlayEnv,
  strokes: readonly Stroke[] = [],
): Promise<OverlayResult> {
  // The interactive stickers are data, never pixels: the overlay draws what is baked.
  const elements = bakedOf(all);
  if (elements.length === 0 && strokes.length === 0) return { kind: 'none' };
  await env.load(elements);
  const drawn = env.draw(elements, OVERLAY_WIDTH, strokes);
  if (!drawn) return { kind: 'failed' };
  const meter = meterOf(drawn.covered, drawn.total);
  if (meter.over) return { kind: 'over', meter };
  const blob = await drawn.png();
  if (!blob || blob.size === 0) return { kind: 'failed' };
  if (blob.size > OVERLAY_MAX_BYTES) return { kind: 'tooBig', meter, bytes: blob.size };
  return { kind: 'ok', blob, meter };
}

/** The live meter: the same drawing at half the size, or null while there is nothing to measure. */
export function liveMeter(
  all: readonly FlashElement[],
  env: Pick<OverlayEnv, 'draw'>,
  width: number,
  strokes: readonly Stroke[] = [],
): Meter | null {
  const elements = bakedOf(all);
  if (elements.length === 0 && strokes.length === 0) return meterOf(0, 1);
  const drawn = env.draw(elements, width, strokes);
  return drawn ? meterOf(drawn.covered, drawn.total) : null;
}
