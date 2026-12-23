import { useEffect, type RefObject } from 'react';

/** Next's announcer says where the person has arrived: it shows nothing and is never silenced. */
const UNTOUCHED = ['SCRIPT', 'STYLE', 'LINK', 'NEXT-ROUTE-ANNOUNCER'];

/**
 * Covers the page with a layer: the page behind stops scrolling, and everything around the layer
 * (the site's header, tab bar and footer, still in the document) is out of reach and out of the
 * reading order. Returns what puts it all back.
 */
function coverPage(root: HTMLElement | null): () => void {
  const html = document.documentElement;
  const previousOverflow = html.style.overflow;
  html.style.overflow = 'hidden';
  const inerted: [HTMLElement, string | null][] = [];
  for (let node: HTMLElement | null = root; node && node !== document.body;) {
    const parent: HTMLElement | null = node.parentElement;
    for (const sibling of parent?.children ?? []) {
      if (sibling !== node && sibling instanceof HTMLElement && !sibling.inert) {
        if (UNTOUCHED.includes(sibling.tagName)) continue;
        sibling.inert = true;
        inerted.push([sibling, sibling.getAttribute('aria-hidden')]);
        sibling.setAttribute('aria-hidden', 'true');
      }
    }
    node = parent;
  }
  return () => {
    html.style.overflow = previousOverflow;
    for (const [element, hidden] of inerted) {
      element.inert = false;
      if (hidden === null) element.removeAttribute('aria-hidden');
      else element.setAttribute('aria-hidden', hidden);
    }
  };
}

/** A layer over the whole page (the Flash viewer, a Live, a call), while it is mounted and `on`. */
export function useFullScreenLayer(rootRef: RefObject<HTMLElement | null>, on = true): void {
  useEffect(() => (on ? coverPage(rootRef.current) : undefined), [rootRef, on]);
}
