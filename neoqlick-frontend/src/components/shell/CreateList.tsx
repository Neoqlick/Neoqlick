import { useLocale, useTranslations } from 'next-intl';
import { Icon } from '@/components/ui/Icon';
import { CREATE_ACTIONS } from '@/lib/shell-bar';
import styles from './Shell.module.css';

/**
 * The three actions of Create, in the bar's sheet and on the page it is without JavaScript: plain
 * links, each a page load of its own (the camera's permission belongs to the page it opens).
 */
export function CreateList() {
  const t = useTranslations('Shell.create');
  const locale = useLocale();
  return (
    <ul className={styles.actions}>
      {CREATE_ACTIONS.map((action) => (
        <li key={action.id}>
          <a href={`/${locale}${action.href}`} className={styles.action}>
            <Icon name={action.icon} size="lg" />
            <span className={styles.actionText}>
              <span className={styles.actionName}>{t(`${action.id}.title`)}</span>
              <span className={styles.actionBody}>{t(`${action.id}.body`)}</span>
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}
