import type { ReactNode } from 'react';
import styles from '@/components/swipe/Matches.module.css';
import { Page } from '@/components/ui/Page';

type LayoutProps = { children: ReactNode; list: ReactNode };

/**
 * The matches' frame: below 64rem the list page or a chat on its own, from 64rem the list beside
 * the open chat (or the invitation to pick one). The list is the `@list` slot, not the layout's own
 * render: a layout is kept across the navigations between the chats, a slot is rendered again, so
 * the list is never older than the last navigation. Without a list (signed out, behind the gate, no
 * matches) the page is a single narrow column. Every route, gate and `noindex` stays the page's.
 */
export default function SwipeMatchesLayout({ children, list }: LayoutProps) {
  return (
    <Page width="default" narrowFirst className={styles.shell}>
      {list}
      <div id="matches-main" className={styles.main} tabIndex={-1}>
        {children}
      </div>
    </Page>
  );
}
