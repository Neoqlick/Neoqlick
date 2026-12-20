import styles from './VerifiedBadge.module.css';
import { Icon } from './Icon';

/**
 * The "verified" tick next to a nickname in the web apps: the team approved the person's
 * verification photo. `label` is the accessible text and the tooltip.
 */
export function VerifiedBadge({ label }: { label: string }) {
  return (
    <span className={styles.badge} title={label}>
      <Icon name="verified" size="sm" />
      <span className={styles.label}>{label}</span>
    </span>
  );
}
