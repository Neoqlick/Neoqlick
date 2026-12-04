import type { FlashViewer } from '@/lib/api/swipe-social';

/**
 * The activity sheet's refresh reads only the first page: the newest people and the number. This
 * merges it into what the sheet already holds: the first page's people first (newest first, as the
 * API answers), then the older ones already loaded that the page does not repeat. When the number
 * went down someone left the list (a block, an account that went), and which of the loaded people
 * it was cannot be known from one page, so the list restarts from that page.
 */
export function mergeViewers(
  held: { items: FlashViewer[]; total: number },
  firstPage: { items: FlashViewer[]; total: number },
): { items: FlashViewer[]; reset: boolean } {
  if (firstPage.total < held.total) return { items: firstPage.items, reset: true };
  const onPage = new Set(firstPage.items.map((viewer) => viewer.ref));
  return {
    items: [...firstPage.items, ...held.items.filter((viewer) => !onPage.has(viewer.ref))],
    reset: false,
  };
}

/** The wait before the next refresh: the usual one, doubled after each failure, at most 8 times it. */
export function refreshDelay(baseMs: number, failures: number): number {
  return baseMs * 2 ** Math.min(Math.max(0, failures), 3);
}
