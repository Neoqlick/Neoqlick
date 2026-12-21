import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { Avatar } from '@/components/ui/Avatar';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { Link } from '@/i18n/navigation';
import type { AppLocale } from '@/i18n/routing';
import type { AuthUser } from '@/lib/api/types';
import { logoutAction } from '@/lib/auth/actions';
import {
  accountSettingsHref,
  accountSiteOrigin,
  cardAccountLinks,
  type AppMenuConfig,
  type AppMenuItem,
} from '@/lib/app-menus';
import { env } from '@/lib/env';
import type { Webapp } from '@/lib/webapps';
import { AppMenuDrawer, AppMenuLink } from './AppMenuDrawer';
import { LocaleSwitcher } from './LocaleSwitcher';
import styles from './AppMenu.module.css';
import { Icon } from '@/components/ui/Icon';

/** Each app's own message namespace (its brand and its "Sign out"). */
export const APP_MESSAGES: Record<Webapp, string> = {
  cruising: 'Cruising',
  swipe: 'Swipe',
  videochat: 'Videochat',
};

type AppMenuProps = {
  /** The page's app, or null on a page of none (the app host's Chats and Create). */
  app: Webapp | null;
  locale: AppLocale;
  config: AppMenuConfig;
  /** The signed-in person, or null. */
  user: AuthUser | null;
  /** The app's "verified" badge on the card (Cruising, Swipe, Videochat). */
  verified?: boolean;
  /** The languages the switcher offers (Cruising's seven; else EN and ES). */
  locales?: readonly AppLocale[];
  /** The app switcher's list, under the sections. */
  switcher?: ReactNode;
  /** Signed in, the button is the person's picture alone (the app host's header). */
  pictureOnly?: boolean;
};

/**
 * "My account": one helper for every app. It points at the account site (account.neoqlick.com)
 * as soon as that is switched on with `ACCOUNT_SSO=true`, else at the app's own account pages.
 */
function myAccountHref(locale: AppLocale): string {
  return accountSettingsHref(
    locale,
    accountSiteOrigin(env.SITE_URL, env.ACCOUNT_SSO, env.ACCOUNT_URL),
  );
}

/**
 * The ☰ button and the drawer of a web app: the user card (who is signed in, the
 * app's profile and the account, or signing in and up), the app's sections from `config`, the
 * app switcher's list (`switcher`), then the rules, the language and signing out.
 */
export async function AppMenu({
  app,
  locale,
  config,
  user,
  verified,
  locales,
  switcher,
  pictureOnly,
}: AppMenuProps) {
  const intl = await getTranslations({ locale });
  // Keys come from each app's configuration (checked against en.json by app-menus.test.ts).
  const t = (key: string) => intl(key as never);

  const link = (item: AppMenuItem, className: string) =>
    item.external || app === null ? (
      <a href={item.href} className={className}>
        {t(item.label)}
      </a>
    ) : (
      <AppMenuLink href={item.href} app={app} className={className} prefetch={item.prefetch}>
        {t(item.label)}
      </AppMenuLink>
    );

  const card = (
    <section className={styles.card} aria-label={t('AppMenu.card.label')}>
      {user ? (
        <>
          <div className={styles.cardWho}>
            <Avatar file={user.avatar} name={user.name} size="md" />
            <div className={styles.cardText}>
              <p className={styles.cardName}>
                <span>{user.name}</span>
                {verified ? (
                  <span className={styles.verified}>
                    <Icon name="verified" size="sm" />
                    {t('AppMenu.card.verified')}
                  </span>
                ) : null}
              </p>
              {user.username ? <p className={styles.cardUsername}>@{user.username}</p> : null}
            </div>
          </div>
          <div className={styles.cardButtons}>
            {config.profile && app ? (
              <AppMenuLink href={config.profile.href} app={app} className={styles.cardPrimary}>
                {t(config.profile.label)}
              </AppMenuLink>
            ) : null}
            <a href={myAccountHref(locale)} className={styles.cardSecondary}>
              {t('AppMenu.card.account')}
            </a>
          </div>
        </>
      ) : (
        <div className={styles.cardButtons}>
          {cardAccountLinks(app ?? 'swipe', config).map(({ id, href }, index) => (
            <Link
              key={id}
              href={href}
              className={index === 0 ? styles.cardPrimary : styles.cardSecondary}
            >
              {id === 'register' ? t('AppMenu.card.register') : t('AppMenu.signIn')}
            </Link>
          ))}
        </div>
      )}
    </section>
  );

  return (
    <AppMenuDrawer
      openLabel={user ? intl('AppMenu.openFor', { name: user.name }) : t('AppMenu.open')}
      closeLabel={t('AppMenu.close')}
      title={t('AppMenu.title')}
      pictureOnly={pictureOnly}
      avatar={user ? <Avatar file={user.avatar} name={user.name} size="sm" /> : null}
    >
      {card}
      {app && config.sections.length > 0 ? (
        <nav className={styles.body} aria-label={t(`${APP_MESSAGES[app]}.brand`)}>
          {config.sections.map((section) => (
            <section
              key={section.id}
              className={styles.section}
              aria-labelledby={`app-menu-${section.id}`}
            >
              <h2 id={`app-menu-${section.id}`} className={styles.heading}>
                {t(section.heading)}
              </h2>
              <ul className={styles.list}>
                {section.items.map((item) => (
                  <li key={item.id}>{link(item, styles.item)}</li>
                ))}
              </ul>
            </section>
          ))}
        </nav>
      ) : null}
      {switcher}
      <div className={styles.footer}>
        {config.footer.length > 0 ? (
          <ul className={styles.list}>
            {config.footer.map((item) => (
              <li key={item.id}>{link(item, styles.item)}</li>
            ))}
          </ul>
        ) : null}
        <LocaleSwitcher variant="inline" locales={locales} />
        {/* Signed out, signing in and up is on the card at the top. */}
        {user ? (
          <form action={logoutAction} data-push-signout="">
            <input type="hidden" name="locale" value={locale} />
            <SubmitButton variant="secondary" size="sm" menuRow>
              {t(app ? `${APP_MESSAGES[app]}.signOut` : 'App.logout')}
            </SubmitButton>
          </form>
        ) : null}
      </div>
    </AppMenuDrawer>
  );
}
