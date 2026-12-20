import type { Page } from '@playwright/test';

/** One control that is too small to hit with a thumb, or that leaves the screen. */
export type TargetFault = { target: string; width: number; height: number };

/**
 * Every interactive control on the page that is smaller than 44 x 44 px where a finger hits it
 * (the control's own box, or the box of its label for a checkbox or a radio, or a transparent
 * hit area that grows from it: the four corners of a 44 px square around its centre must land on
 * it). A link inside a line of running text is exempt, as in WCAG 2.5.8; so is the skip link,
 * which is off screen until it takes the focus. Run it with a coarse pointer.
 */
export async function smallTargets(page: Page): Promise<TargetFault[]> {
  return page.evaluate(() => {
    const MIN = 44;
    const faults: { target: string; width: number; height: number }[] = [];
    const selector = [
      'a[href]',
      'button',
      'summary',
      'select',
      'textarea',
      'input:not([type=hidden])',
      '[role=button]',
      '[role=tab]',
      '[role=link]',
      '[role=menuitem]',
      '[role=switch]',
      '[role=checkbox]',
      '[role=radio]',
    ].join(',');

    const name = (el: Element) => {
      const text = (el.getAttribute('aria-label') || el.textContent || '')
        .trim()
        .replace(/\s+/g, ' ');
      return `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : ''} "${text.slice(0, 40)}"`;
    };
    const shown = (el: Element) => {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return false;
      for (let node: Element | null = el; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
        // aria-hidden only hides a thing from a screen reader: a finger still hits it.
        if (node.hasAttribute('hidden')) return false;
        // A box of a pixel that clips what it holds (the visually-hidden class: a honeypot field).
        const box = node.getBoundingClientRect();
        if (box.width <= 1 && box.height <= 1 && /(hidden|clip)/.test(style.overflow)) return false;
        // What a closed <details> holds, but its summary, is not there to touch.
        if (node instanceof HTMLDetailsElement && !node.open) {
          const summary = node.querySelector(':scope > summary');
          if (!summary || !summary.contains(el)) return false;
        }
      }
      return true;
    };
    // A link in a sentence: inline, with text of its own around it. The text may sit beside the
    // link's wrapper (a name inside a `span`), so climb the inline-level ancestors up to the first
    // block and look for text among their siblings.
    const inRunningText = (el: Element) => {
      // Inline itself, or the item of an inline-level flex box (the browser makes it a block).
      const inlineLevel = (node: Element) => getComputedStyle(node).display.startsWith('inline');
      const parentOfEl = el.parentElement;
      if (!inlineLevel(el) && !(parentOfEl && inlineLevel(parentOfEl))) return false;
      let node: Element | null = el;
      while (node?.parentElement) {
        const parent: Element = node.parentElement;
        const hasText = [...parent.childNodes].some(
          (child) =>
            child !== node &&
            child.nodeType === Node.TEXT_NODE &&
            (child.textContent ?? '').trim().length > 0,
        );
        if (hasText) return true;
        if (!inlineLevel(parent)) return false;
        node = parent;
      }
      return false;
    };
    const hits = (el: Element, rect: DOMRect) => {
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const half = MIN / 2 - 1;
      return [
        [cx - half, cy - half],
        [cx + half, cy - half],
        [cx - half, cy + half],
        [cx + half, cy + half],
      ].every(([x, y]) => {
        const hit = document.elementFromPoint(x, y);
        return hit !== null && el.contains(hit);
      });
    };

    for (const el of document.querySelectorAll(selector)) {
      if (el.closest('.skip-link') || el.classList.contains('skip-link')) continue;
      if (!shown(el)) continue;
      if (el instanceof HTMLInputElement && el.type === 'file') continue;
      if (inRunningText(el)) continue;
      // A checkbox, a radio or a switch is hit through its label (or the row it sits in).
      let box: Element = el;
      if (el instanceof HTMLInputElement && ['checkbox', 'radio'].includes(el.type)) {
        const label = el.closest('label') ?? (el.labels ? el.labels[0] : null);
        if (label) box = label;
      }
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const rect = box.getBoundingClientRect();
      if (rect.width >= MIN - 0.5 && rect.height >= MIN - 0.5) continue;
      if (hits(box, rect) && el === box) continue;
      faults.push({
        target: name(el),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      });
    }
    window.scrollTo({ top: 0, behavior: 'instant' });
    return faults;
  });
}

/** Boxes that clip what lies past their edge on purpose (a map, a cropped photo, a carousel). */
const CLIPPED_ON_PURPOSE: string[] = [
  // The map clips its tiles to its box.
  '.leaflet-container',
  // Decorations that the page cuts at its edge on purpose (the portal's hero and band).
  '[data-clip="decor"]',
];

/**
 * A block that runs from edge to edge of the screen inside `main` on purpose (the portal's hero and
 * closing band): it is excused from the container check, never from the screen one. The page marks
 * it with `data-bleed`; no class name is ever a reason.
 */
const FULL_BLEED = '[data-bleed]';

/**
 * The page is no wider than the screen, and no visible box reaches past its right edge or past the
 * content box of the page's container (the `main` element's box less its padding): a count that
 * runs 8 px past the map is as much a fault as one that runs off the screen. A box that cuts its
 * own text on purpose (`overflow-x: hidden` or `clip` with `text-overflow: ellipsis`) is measured
 * by its own box: the text it hides is not past anything.
 */
export async function overflow(page: Page): Promise<string[]> {
  return page.evaluate(
    ([CLIPPED, BLEED]) => {
      const view = document.documentElement.clientWidth;
      const out: string[] = [];
      if (document.documentElement.scrollWidth > view) {
        out.push(`page ${document.documentElement.scrollWidth} > ${view}`);
      }
      const main = document.querySelector('main');
      let from = -Infinity;
      let to = Infinity;
      if (main) {
        const box = main.getBoundingClientRect();
        const style = getComputedStyle(main);
        from = box.left + parseFloat(style.paddingLeft);
        to = box.right - parseFloat(style.paddingRight);
      }
      // Inside something that scrolls sideways on purpose, one clipped on purpose (listed: `hidden`
      // and `clip` do not pass silently), or fixed; or itself such a box.
      const excused = (el: Element) => {
        if (CLIPPED.some((name) => el.matches(name))) return true;
        for (
          let node = el.parentElement;
          node && node !== document.body;
          node = node.parentElement
        ) {
          const style = getComputedStyle(node);
          if (/(auto|scroll)/.test(style.overflowX)) return true;
          if (/(hidden|clip)/.test(style.overflowX) && CLIPPED.some((name) => node.matches(name)))
            return true;
          if (style.position === 'fixed') return true;
          if (style.visibility === 'hidden' || style.display === 'none') return true;
        }
        return false;
      };
      for (const el of document.querySelectorAll('body *')) {
        if (el.closest('.skip-link')) continue;
        const box = el.getBoundingClientRect();
        if (box.width === 0) continue;
        // The text a box holds may run past the box itself (a nowrap line in a narrow box).
        let right = box.right;
        let left = box.left;
        // (not a 1 px box that clips its text, as the visually-hidden class does)
        if (
          box.width > 1 &&
          [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim())
        ) {
          // Its own text only: what a child holds (a visually-hidden label, clipped to a pixel)
          // is measured by that child.
          for (const node of el.childNodes) {
            if (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) continue;
            const range = document.createRange();
            range.selectNode(node);
            const text = range.getBoundingClientRect();
            if (text.width > 0) {
              right = Math.max(right, text.right);
              left = Math.min(left, text.left);
            }
          }
        }
        const style = getComputedStyle(el);
        // A box that ends its text with an ellipsis clips it on purpose: its own box is what counts.
        if (/(hidden|clip)/.test(style.overflowX) && style.textOverflow === 'ellipsis') {
          right = box.right;
          left = box.left;
        }
        const rect = { left, right };
        if (style.position === 'fixed' || style.visibility === 'hidden') continue;
        const inMain = main?.contains(el) && el !== main;
        const pastScreen = rect.right > view + 1 || rect.left < -1;
        const bleeding = el.closest(BLEED) !== null;
        const pastContainer = inMain && !bleeding && (rect.right > to + 1 || rect.left < from - 1);
        if (!pastScreen && !pastContainer) continue;
        if (excused(el)) continue;
        out.push(
          `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 30)} ${Math.round(rect.left)}..${Math.round(rect.right)} (${pastScreen ? 'screen' : 'container'} ${Math.round(from)}..${Math.round(to)})`,
        );
      }
      return out.slice(0, 5);
    },
    [CLIPPED_ON_PURPOSE, FULL_BLEED] as const,
  );
}
