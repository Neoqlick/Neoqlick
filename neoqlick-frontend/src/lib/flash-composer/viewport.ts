/** What the text layer occupies: the part of the screen that is not under the keyboard. */
export type VisibleBox = { top: number; height: number };

type ViewportLike = { height: number; offsetTop: number };

/**
 * Phone browsers do not resize the page when the keyboard opens: Chrome on Android shrinks only
 * the visual viewport and Safari on iOS also scrolls it. The layer takes the visual viewport's
 * own top and height, so its controls sit above the keyboard on both; without one it fills the
 * layout viewport (null: the stylesheet's own height).
 */
export function visibleBox(viewport: ViewportLike | null | undefined): VisibleBox | null {
  if (!viewport || !(viewport.height > 0)) return null;
  return { top: Math.max(0, viewport.offsetTop), height: viewport.height };
}

/** How much of the layout viewport the keyboard covers, 0 when none. */
export function keyboardInset(
  innerHeight: number,
  viewport: ViewportLike | null | undefined,
): number {
  if (!viewport) return 0;
  return Math.max(0, Math.round(innerHeight - viewport.height - viewport.offsetTop));
}
