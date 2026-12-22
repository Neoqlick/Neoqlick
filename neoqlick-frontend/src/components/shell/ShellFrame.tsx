import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { createHash } from 'node:crypto';
import { shellPushForgetAction, shellPushReleaseAction } from '@/app/[locale]/(shell)/push-actions';
import { Logo } from '@/components/brand/Logo';
import { InstallNeoqlick } from '@/components/install/InstallNeoqlick';
import { AppMenu } from '@/components/layout/AppMenu';
import { AppServiceWorker } from '@/components/layout/AppServiceWorker';
import { NotificationBell } from '@/components/notifications/NotificationBell';
import { PushOwner } from '@/components/notifications/PushOwner';
import { PushSignOut } from '@/components/notifications/PushSignOut';
import { Page } from '@/components/ui/Page';
import { ClientMessages } from '@/i18n/ClientMessages';
import { SHELL_BASE_NAMESPACES, SHELL_NAMESPACES } from '@/i18n/client-namespaces';
import { routing, type AppLocale } from '@/i18n/routing';
import { appsOnce, unreadOnce } from '@/lib/api/switcher';
import type { AuthUser } from '@/lib/api/types';
import { shellMenu } from '@/lib/app-menus';
import { env, legalOwner } from '@/lib/env';
import { notificationsHref } from '@/lib/notifications';
import { SHELL_HOME } from '@/lib/shell-host';
import { chatsUnreadOnce } from '@/lib/shell-request';
import { splitApps, type Webapp } from '@/lib/webapps';
import { ShellBar } from './ShellBar';
import styles from './Shell.module.css';

type ShellFrameProps = {
  /** The page's app, or null on a page of none (Chats, Create). */
  app: Webapp | null;
  locale: AppLocale;
  user: AuthUser | null;
  /** The person has entered the page's app (its menu and its "My profile"). */
  entered?: boolean;
  verified?: boolean;
  children: ReactNode;
};

/** Tells one account from another in the browser without saying which it is. */
const markOf = (id: string) => createHash('sha256').update(id).digest('base64url').slice(0, 12);

/**
 * The bell's app on the app host: the page's own when the person has entered it, else the first
 * they have. Null with no app entered (there is nothing to be told) or when it is not known.
 */
export function bellApp(page: Webapp | null, entered: readonly Webapp[]): Webapp | null {
  return page && entered.includes(page) ? page : (entered[0] ?? null);
}

/**
 * The one frame of the app host, for the three apps and the pages of none: the Neoqlick logo with no
 * app's name, the bar, the bell of every app the person has entered, and their picture, which opens
 * the menu. There is no footer (its links are in the menu) and no app switcher (the bar is here). A
 * count that cannot be read is not shown; nothing of the frame is an error.
 */
export async function ShellFrame({
  app,
  locale,
  user,
  entered = false,
  verified = false,
  children,
}: ShellFrameProps) {
  const t = await getTranslations({ locale, namespace: 'Common' });
  const ti = await getTranslations({ locale, namespace: 'Install' });
  const tc = await getTranslations({ locale, namespace: 'Shell.create' });
  const [apps, unread, chats] = user
    ? await Promise.all([
        appsOnce().catch(() => null),
        unreadOnce().catch(() => null),
        chatsUnreadOnce().catch(() => null),
      ])
    : [null, null, null];
  const yours = splitApps(apps?.items)?.entered ?? [];
  const bell = bellApp(app, yours);
  const endpoint = bell ? `/${locale}/chats/api/counts` : null;

  return (
    <div className={styles.frame}>
      <AppServiceWorker script="/app-sw.js" />
      {user ? (
        <>
          <PushSignOut unsubscribeAction={shellPushForgetAction} />
          <PushOwner account={markOf(user.id)} releaseAction={shellPushReleaseAction} />
        </>
      ) : null}
      <ClientMessages base={SHELL_BASE_NAMESPACES} extra={SHELL_NAMESPACES}>
        <header className={styles.header} data-shell-header="">
          <a href={`/${locale}${SHELL_HOME}`} className={styles.home} aria-label={t('homeLabel')}>
            <Logo size="sm" />
          </a>
          <ShellBar chats={chats} endpoint={endpoint} />
          <div className={styles.tools}>
            {bell && endpoint ? (
              <NotificationBell
                app={bell}
                initial={unread?.total ?? 0}
                endpoint={endpoint}
                // Of one app, its own list; of more, every app's, which is what the bell counts.
                href={`/${locale}${notificationsHref(bell)}${yours.length > 1 ? '?app=all' : ''}`}
              />
            ) : null}
            <AppMenu
              app={app}
              locale={locale}
              config={shellMenu(
                app,
                { signedIn: Boolean(user), entered },
                { locale, siteUrl: env.SITE_URL, legal: Boolean(legalOwner) },
              )}
              user={user}
              verified={verified}
              locales={routing.locales}
              pictureOnly
            />
          </div>
        </header>
      </ClientMessages>
      <InstallNeoqlick
        texts={{
          title: ti('title'),
          ios: ti('ios'),
          button: ti('button'),
          close: tc('close'),
        }}
      />
      <main className={styles.main}>
        <Page width="wide">{children}</Page>
      </main>
    </div>
  );
}
