import styles from './CruisingMedia.module.css';
import { Icon } from '@/components/ui/Icon';

type VerifiedBadgeProps = {
  /** "Verified" / "Verificado". */
  label: string;
  /** What the badge means (never claims an ID check); the tooltip and the screen reader's text. */
  help: string;
};

/** A fuchsia tick and the word, next to a verified member's nickname. */
export function VerifiedBadge({ label, help }: VerifiedBadgeProps) {
  return (
    <span className={styles.badge} title={help}>
      <Icon name="verified" size="sm" />
      <span>{label}</span>
      <span className={styles.srOnly}>. {help}</span>
    </span>
  );
}
