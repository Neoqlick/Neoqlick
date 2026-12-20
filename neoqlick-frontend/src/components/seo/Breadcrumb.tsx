import { Link } from '@/i18n/navigation';
import adult from '@/components/adult/adult.module.css';

export type BreadcrumbItem = { name: string; href?: string };

/**
 * A breadcrumb trail; the last item is the current page (no link). Pages build the structured
 * data's `BreadcrumbList` from the same items, so the two cannot differ.
 */
export function Breadcrumb({ label, items }: { label: string; items: readonly BreadcrumbItem[] }) {
  return (
    <nav aria-label={label} className={adult.muted}>
      {items.map((item, index) => (
        <span key={item.name + index}>
          {index > 0 ? ' › ' : null}
          {item.href ? (
            <Link href={item.href} className={adult.inlineLink}>
              {item.name}
            </Link>
          ) : (
            <span aria-current="page">{item.name}</span>
          )}
        </span>
      ))}
    </nav>
  );
}
