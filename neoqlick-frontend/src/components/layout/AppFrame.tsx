import type { ReactNode } from 'react';
import styles from './AppFrame.module.css';

/**
 * Every web app's layout (architecture 6.6): its `AppHeader`, the page at `--wrap` and its
 * `AppFooter` at the bottom of short pages.
 */
export function AppFrame({
  header,
  footer,
  tabbar,
  children,
}: {
  header: ReactNode;
  footer: ReactNode;
  /** A bottom bar under 64rem (Swipe's tabs); the frame leaves room for it. */
  tabbar?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={tabbar ? `${styles.frame} ${styles.withTabbar}` : styles.frame}>
      {header}
      <main className={styles.main}>{children}</main>
      {footer}
      {tabbar}
    </div>
  );
}
