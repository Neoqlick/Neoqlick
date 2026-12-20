import { Link } from '@/i18n/navigation';
import adult from '@/components/adult/adult.module.css';
import styles from './Breadcrumb.module.css';

export type BreadcrumbItem = { name: string; href?: string };

/**
 * A breadcrumb trail, a list of steps; the last is the current page (no link). Pages build the
 * structured data's `BreadcrumbList` from the same items, so the two cannot differ.
 */
export function Breadcrumb({ label, items }: { label: string; items: readonly BreadcrumbItem[] }) {
  return (
    <nav aria-label={label} className={adult.muted}>
      <ol className={styles.list}>
        {items.map((item, index) => (
          <li key={item.name + index} className={styles.item}>
            {item.href ? (
              <Link href={item.href} className={adult.inlineLink}>
                {item.name}
              </Link>
            ) : (
              <span aria-current="page">{item.name}</span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}
