import type { ReactNode } from 'react';
import { PageHeader } from '@/components/ui/PageHeader';
import { Link } from '@/i18n/navigation';
import styles from './MeShell.module.css';
import { Page } from '@/components/ui/Page';

export type MeNavItem = { href: string; label: string; current: boolean };

type MeShellProps = {
  title: string;
  lead?: string;
  /**
   * What stays at the left on a wide screen: the person's card on the home. Phones show it first,
   * above the content. Without it (the card could not be read) the page is just its content.
   */
  aside?: ReactNode;
  /** The pages of the profile, its home first: a column from 64 rem; phones show only the way home. */
  nav?: { label: string; items: MeNavItem[] };
  children: ReactNode;
};

/**
 * The frame of an app's "My profile" (design "My profile", version 3): the title, a fixed column
 * at the left (the card, or the sub-navigation of a section's page) and the content. It knows
 * nothing of any app: each brings its own pieces, so the three apps share one layout.
 */
export function MeShell({ title, lead, aside, nav, children }: MeShellProps) {
  const side = Boolean(aside) || Boolean(nav);
  return (
    <Page width="default" className={styles.page}>
      <PageHeader title={title} lead={lead} />
      <div className={side ? styles.layout : styles.single}>
        {side ? (
          <div className={styles.side}>
            {nav ? (
              <nav aria-label={nav.label} className={styles.nav}>
                <ul className={styles.navList}>
                  {nav.items.map((item) => (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        className={styles.navLink}
                        aria-current={item.current ? 'page' : undefined}
                      >
                        {item.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              </nav>
            ) : null}
            {aside}
          </div>
        ) : null}
        <div className={styles.content}>{children}</div>
      </div>
    </Page>
  );
}
