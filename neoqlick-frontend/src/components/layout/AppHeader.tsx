import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { Logo } from '@/components/brand/Logo';
import { Button } from '@/components/ui/Button';
import type { AppLocale } from '@/i18n/routing';
import type { AuthUser } from '@/lib/api/types';
import type { AppMenuConfig } from '@/lib/app-menus';
import type { Webapp } from '@/lib/webapps';
import { APP_MESSAGES, AppMenu } from './AppMenu';
import { AppMenuLink } from './AppMenuDrawer';
import styles from './AppMenu.module.css';

type AppHeaderProps = {
  app: Webapp;
  locale: AppLocale;
  config: AppMenuConfig;
  /** The signed-in person (the menu's avatar and user card), or null. */
  user: AuthUser | null;
  /** The app's "verified" badge on the user card (Cruising, Swipe, Videochat). */
  verified?: boolean;
  /** The "18+" badge next to the wordmark (Videochat, Swipe, Cruising). */
  adult?: boolean;
  /** The app's call to action, shown from 40rem up (Cruising's "Propose a spot"). */
  action?: ReactNode;
  /** The notification bell (Cruising, for entered members). */
  bell?: ReactNode;
  locales?: readonly AppLocale[];
};

/**
 * Every web app's header: the Neoqlick logo, the app's wordmark and badge, from 64rem its main
 * links (`config.main`), and on the right its call to action, signing in and up for a visitor, its
 * bell and the ☰ button of the menu drawer (with the person's avatar when signed in). Under 64rem
 * the drawer is the only navigation.
 */
export async function AppHeader({
  app,
  locale,
  config,
  user,
  verified,
  adult = false,
  action,
  bell,
  locales,
}: AppHeaderProps) {
  const intl = await getTranslations({ locale });
  const t = (key: string) => intl(`${APP_MESSAGES[app]}.${key}` as never);
  // Swipe and Videochat need an account, so signing up comes first there, like on their landings.
  const registerFirst = app !== 'cruising';
  const signIn = (
    <Button
      key="signIn"
      href={config.signInHref}
      size="sm"
      variant={registerFirst || action ? 'ghost' : 'outline'}
    >
      {intl('AppMenu.signIn')}
    </Button>
  );
  const register = (
    <Button
      key="register"
      href={config.registerHref}
      size="sm"
      variant={registerFirst || !action ? 'primary' : 'outline'}
    >
      {intl('AppMenu.card.register')}
    </Button>
  );
  return (
    <header className={styles.header}>
      <div className={styles.brand}>
        <Logo href={`/${app}`} size="sm" label={t('homeLabel')} />
        <span className={styles.brandApp}>{t('brand')}</span>
        {adult ? <span className={styles.adultBadge}>{t('adultBadge')}</span> : null}
      </div>
      {config.main.length > 0 ? (
        <nav className={styles.mainNav} aria-label={t('brand')}>
          <ul className={styles.mainList}>
            {config.main.map((item) => (
              <li key={item.id}>
                <AppMenuLink href={item.href} app={app} className={styles.mainLink}>
                  {intl(item.label as never)}
                </AppMenuLink>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}
      <div className={styles.actions}>
        {action ? <div className={styles.action}>{action}</div> : null}
        {user ? null : (
          <div className={styles.account}>
            {registerFirst ? [register, signIn] : [signIn, register]}
          </div>
        )}
        {bell}
        <AppMenu
          app={app}
          locale={locale}
          config={config}
          user={user}
          verified={verified}
          locales={locales}
        />
      </div>
    </header>
  );
}
