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
    if (current && bar.scrollWidth > bar.clientWidth) {
      const at = current.getBoundingClientRect().left - bar.getBoundingClientRect().left;
      bar.scrollLeft += at - (bar.clientWidth - current.offsetWidth) / 2;
    }
    mark();
    // A tab focused while half in view is brought fully in, clear of the fade (the browser's own
    // scroll leaves it cut off).
    const reveal = (event: FocusEvent) => {
      if (bar.scrollWidth <= bar.clientWidth) return;
      (event.target as HTMLElement).scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    bar.addEventListener('scroll', mark, { passive: true });
    bar.addEventListener('focusin', reveal);
    // The row and its list change size with the window and when the fonts load.
    const sizes = new ResizeObserver(mark);
    sizes.observe(bar);
    if (bar.firstElementChild) sizes.observe(bar.firstElementChild);
    return () => {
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
