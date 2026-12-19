import type { ReactNode } from 'react';
import { getTranslations } from 'next-intl/server';
import type { AppLocale } from '@/i18n/routing';
import { Logo } from '@/components/brand/Logo';
import { Avatar } from '@/components/ui/Avatar';
import { Page, type PageWidth } from '@/components/ui/Page';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { AuthUser } from '@/lib/api/types';
import { logoutAction } from '@/lib/auth/actions';
import { AppNav, type AppNavItem } from './AppNav';
import { LocaleSwitcher } from './LocaleSwitcher';
import styles from './AppShell.module.css';

/** Dense app layout for the admin panel. */
export async function AppShell({
  locale,
  user,
  areaLabel,
  items,
  locales,
  switcher,
  width = 'default',
  children,
}: {
  locale: AppLocale;
  user: AuthUser;
  areaLabel: string;
  items: AppNavItem[];
  /** The languages the switcher offers (EN and ES). */
  locales?: readonly AppLocale[];
  /** The app switcher (the account site's; the admin panel is not an app and has none). */
  switcher?: ReactNode;
  /** The content's container: `default` for the account, `wide` for the admin's tables. */
  width?: PageWidth;
  children: ReactNode;
}) {
  const t = await getTranslations({ locale, namespace: 'App' });
  const tc = await getTranslations({ locale, namespace: 'Common' });

  return (
    <div className={styles.shell}>
      <a className="skip-link" href="#app-main">
        {tc('skipToContent')}
      </a>
      <aside className={styles.sidebar} data-print="hide">
        <div className={styles.brandRow}>
          <div className={styles.brandMain}>
            <Logo href="/" size="sm" label={tc('homeLabel')} />
            <span className={styles.area}>{areaLabel}</span>
          </div>
          {switcher ? <div className={styles.switcherRow}>{switcher}</div> : null}
        </div>
        <AppNav items={items} label={t('navLabel')} />
        <div className={styles.userBox}>
          <span className={styles.userName}>
            <Avatar file={user.avatar} name={user.name} size="sm" />
            {t('signedInAs', { name: user.name })}
          </span>
          <div className={styles.userActions}>
            <LocaleSwitcher locales={locales} />
            <form action={logoutAction}>
              <input type="hidden" name="locale" value={locale} />
              <SubmitButton variant="secondary" size="sm">
                {t('logout')}
              </SubmitButton>
            </form>
          </div>
        </div>
      </aside>
      <main id="app-main" className={styles.main}>
        <Page width={width}>{children}</Page>
      </main>
    </div>
  );
}
