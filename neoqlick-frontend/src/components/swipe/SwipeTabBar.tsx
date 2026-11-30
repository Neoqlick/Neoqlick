import { getTranslations } from 'next-intl/server';
import { AppMenuLink } from '@/components/layout/AppMenuDrawer';
import type { AppMenuItem } from '@/lib/app-menus';
import styles from './SwipeTabBar.module.css';

/**
 * Swipe's bottom bar under 64rem (architecture 6.2.1.13 and 10.8): plain links in a labelled
 * `<nav>`, never prefetched, the current page marked with `aria-current`. From 64rem the header
 * shows the same links. It is drawn only while a social feature is on (see `swipeMenu`).
 */
export async function SwipeTabBar({ items }: { items: AppMenuItem[] }) {
  const t = await getTranslations();
  return (
    <nav className={styles.bar} aria-label={t('SwipeTabs.label')} data-print="hide">
      <ul className={styles.list}>
        {items.map((item) => (
          <li key={item.id} className={styles.item}>
            <AppMenuLink href={item.href} app="swipe" className={styles.link} prefetch={false}>
              {t(item.label as never)}
            </AppMenuLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
