import { getTranslations } from 'next-intl/server';
import type { AppLocale } from '@/i18n/routing';
import { accountUrl } from '@/lib/account-links';
import { visibleAlsoOn, type AlsoOnEntry, type LinkApp } from '@/lib/linked-profiles';
import { alsoOnUrl } from '@/lib/linked-profiles-links';
import { onShellHost } from '@/lib/shell-request';
import styles from './AlsoOnRow.module.css';

type AlsoOnRowProps = {
  locale: AppLocale;
  /** The app whose profile page this is. */
  page: LinkApp;
  /** What the profile route returned: absent or empty means nothing is shown. */
  alsoOn: readonly AlsoOnEntry[] | undefined;
  /** The person's own page: the row is a preview, with the way to the switches. */
  mine?: boolean;
};

/**
 * "Also on Swipe" under the name of a Cruising profile, "Also on Cruising" under a Swipe one: a
 * plain link to the same person's profile in the other app, shown only when the API returned it.
 * Not prefetched (a plain `<a>`), no query, `noopener noreferrer`. On a person's own page the
 * link to the switches shows even without a row; nobody else sees that.
 */
export async function AlsoOnRow({ locale, page, alsoOn, mine = false }: AlsoOnRowProps) {
  const rows = visibleAlsoOn(alsoOn, page);
  if (rows.length === 0 && !mine) return null;
  const t = await getTranslations({ locale, namespace: 'LinkedProfiles.row' });
  const names = await getTranslations({ locale, namespace: 'AppSwitcher.apps' });

  const onShell = await onShellHost();

  return (
    <div className={styles.row}>
      {rows.length > 0 ? (
        <>
          <p id={`also-on-${page}`} className={styles.label}>
            {t('label')}
          </p>
          <ul className={styles.list} aria-labelledby={`also-on-${page}`}>
            {rows.map((row) => {
              const app = names(`${row.app}.name`);
              return (
                <li key={row.app}>
                  <a
                    href={alsoOnUrl(row.app, row.nickname, locale, onShell)}
                    rel="noopener noreferrer"
                    className={styles.link}
                    aria-label={t('link', { app, nickname: row.nickname })}
                  >
                    {app}
                  </a>
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
      {mine ? (
        <p className={styles.manage}>
          <a href={accountUrl(locale, '/linked-profiles')} className="link-alone">
            {t('manage')}
          </a>
        </p>
      ) : null}
    </div>
  );
}
