import type { ReactNode } from 'react';
import styles from './AppFrame.module.css';
import { Page } from '@/components/ui/Page';

/**
 * Every web app's layout: its `AppHeader`, the page in a `Page` (wide, unless the page picks a
 * narrower one) and its `AppFooter` at the bottom of short pages.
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
      <main className={styles.main}>
        <Page width="wide">{children}</Page>
      </main>
      {footer}
      {tabbar}
    </div>
  );
}
