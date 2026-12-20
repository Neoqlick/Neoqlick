import type { ReactNode } from 'react';
import styles from './EmptyState.module.css';

/**
 * An empty list or page: an icon (the brand's symbol, drawn by the theme, unless another or `null` is
 * given), a title, one sentence and at most one action, a `Button` at its own width. The wording is
 * friendly and has no exclamation mark. `compact` is for a list inside a panel or a dropdown (the
 * admin's queues, the map's search): no dashed frame and no icon unless one is given.
 */
export function EmptyState({
  title,
  body,
  action,
  icon,
  headingLevel = 2,
  compact = false,
}: {
  title: string;
  body?: ReactNode;
  action?: ReactNode;
  /** `null` leaves the icon out. */
  icon?: ReactNode;
  headingLevel?: 2 | 3;
  compact?: boolean;
}) {
  const Heading = headingLevel === 2 ? 'h2' : 'h3';
  const shown = icon === undefined ? compact ? null : <span className={styles.symbol} /> : icon;
  return (
    <div
      className={compact ? `${styles.empty} ${styles.compact}` : styles.empty}
      data-empty-state=""
    >
      {shown ? (
        <span className={styles.icon} aria-hidden="true">
          {shown}
        </span>
      ) : null}
      <Heading className={styles.title}>{title}</Heading>
      {body ? <p className={styles.body}>{body}</p> : null}
      {action ? <div className={styles.action}>{action}</div> : null}
    </div>
  );
}
