import { Link } from '@/i18n/navigation';
import styles from './CruisingProfile.module.css';

export type MeNavItem = { href: string; label: string; current: boolean };

/**
 * The sub-navigation of `/me`: the overview and one page per section, plain links that work
 * without JavaScript. On phones the links wrap (nothing is hidden by a sideways scroll); from
 * 64rem they are a column.
 */
export function MeNav({ label, items }: { label: string; items: MeNavItem[] }) {
  return (
    <nav className={styles.meNav} aria-label={label}>
      <ul className={styles.meNavList}>
        {items.map((item) => (
          <li key={item.href}>
            <Link
              href={item.href}
              className={styles.meNavLink}
              aria-current={item.current ? 'page' : undefined}
            >
              {item.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
