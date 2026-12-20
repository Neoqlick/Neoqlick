'use client';

import { useEffect, useRef } from 'react';
import { Link, usePathname } from '@/i18n/navigation';
import styles from './AppShell.module.css';

export type AppNavItem = {
  /** Locale-less href, e.g. `/admin/leads`. */
  href: string;
  label: string;
  /** Only highlight on an exact match (dashboards / section roots). */
  exact?: boolean;
};

/** Room kept clear of the fade at the end of the row that has more tabs. */
const FADE = 40;
/** The gutter a tab stops at from the left edge (the row's padding, and the CSS's scroll padding). */
const GUTTER = 16;

/**
 * Where the row starts scrolled so the current tab is whole and clear of the fade, and the left
 * edge falls where a tab starts rather than through the middle of one: the leftmost tab start
 * (a gutter in from the edge, where the CSS hides what is left of the tab before it) that still leaves the current tab fully in view (so it has its neighbours before it). Only when
 * the current tab is among the last ones, and no tab starts that close to the end, does the row
 * stop at its end with a faded tab at the left.
 */
export function startingOffset(bar: HTMLElement, current: HTMLElement): number {
  const origin = bar.getBoundingClientRect().left - bar.scrollLeft;
  const tabs = [...bar.querySelectorAll<HTMLElement>('li')];
  const max = bar.scrollWidth - bar.clientWidth;
  const end = current.getBoundingClientRect().right - origin;
  const last = tabs[tabs.length - 1]?.contains(current) ?? false;
  const room = last ? 8 : FADE;
  for (const tab of tabs) {
    const offset = Math.max(0, tab.getBoundingClientRect().left - origin - GUTTER);
    // The last tab ends the row: a start a pixel or two short of its end would leave the fade over
    // the tab's own end.
    if (offset <= max && offset + bar.clientWidth - room >= end) return last ? max : offset;
  }
  return max;
}

export function AppNav({ items, label }: { items: AppNavItem[]; label: string }) {
  const pathname = usePathname();
  const nav = useRef<HTMLElement>(null);
  // Where the tabs scroll sideways (the account bar on a phone) the current one starts in view,
  // and the ends that have more tabs say so (the CSS fades them).
  useEffect(() => {
    const bar = nav.current;
    if (!bar) return;
    const mark = () => {
      bar.dataset.fadeStart = String(bar.scrollLeft > 1);
      bar.dataset.fadeEnd = String(bar.scrollLeft + bar.clientWidth < bar.scrollWidth - 1);
    };
    const current = bar.querySelector<HTMLElement>('[aria-current="page"]');
    const place = () => {
      if (current && bar.scrollWidth > bar.clientWidth)
        bar.scrollLeft = startingOffset(bar, current);
      mark();
    };
    place();
    // The brand fonts load after the first paint and change the tabs' widths by a pixel or two (a
    // row that fitted can now overflow): place it again once they are in, unless the person has
    // already moved it.
    const state = { moved: false };
    const move = () => {
      state.moved = true;
    };
    for (const type of ['pointerdown', 'wheel', 'keydown', 'touchstart']) {
      bar.addEventListener(type, move, { passive: true });
    }
    void document.fonts?.ready.then(() => {
      if (!state.moved) place();
    });
    // A tab focused while cut off, or under a fade, is brought in to the gutter, where the row
    // snaps (the browser's own scroll would stop at the edge and the snap would then pull it back).
    const reveal = (event: FocusEvent) => {
      state.moved = true;
      if (bar.scrollWidth <= bar.clientWidth) return;
      const tab = event.target as HTMLElement;
      const [row, at] = [bar.getBoundingClientRect(), tab.getBoundingClientRect()];
      if (at.left >= row.left + GUTTER && at.right <= row.right - FADE) return;
      tab.scrollIntoView({ block: 'nearest', inline: 'start' });
    };
    bar.addEventListener('scroll', mark, { passive: true });
    bar.addEventListener('focusin', reveal);
    // The row and its list change size with the window and when the fonts load.
    const sizes = new ResizeObserver(mark);
    sizes.observe(bar);
    if (bar.firstElementChild) sizes.observe(bar.firstElementChild);
    return () => {
      for (const type of ['pointerdown', 'wheel', 'keydown', 'touchstart']) {
        bar.removeEventListener(type, move);
      }
      bar.removeEventListener('scroll', mark);
      bar.removeEventListener('focusin', reveal);
      sizes.disconnect();
    };
  }, [pathname]);
  return (
    <nav ref={nav} className={styles.nav} aria-label={label}>
      <ul className={styles.list}>
        {items.map((item) => {
          const active = item.exact
            ? pathname === item.href
            : pathname === item.href || pathname.startsWith(`${item.href}/`);
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                className={[styles.navLink, active ? styles.active : ''].filter(Boolean).join(' ')}
                aria-current={active ? 'page' : undefined}
              >
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
