import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { NEOQLICK_EXOCLICK_VERIFICATION } from '@/lib/neoqlick-exoclick';
import type { ReactNode } from 'react';
import { APP_NAMESPACES, ClientMessages } from '@/i18n/ClientMessages';
import { SHELL_BASE_NAMESPACES } from '@/i18n/client-namespaces';
import { AppHeader } from '@/components/layout/AppHeader';
import { BellSlot } from '@/components/notifications/BellSlot';
import { PushSignOut } from '@/components/notifications/PushSignOut';
import { AppFrame } from '@/components/layout/AppFrame';
import { AppFooter } from '@/components/layout/AppFooter';
import { AppServiceWorker } from '@/components/layout/AppServiceWorker';
import { swipeMenu } from '@/lib/app-menus';
import { SwipeTabBar } from '@/components/swipe/SwipeTabBar';
import { WebappProvider } from '@/i18n/navigation';
import { resolveCruisingLocale } from '@/i18n/locale';
import { appLocales } from '@/lib/locales';
import { getSwipeStatus } from '@/lib/api/swipe';
import { getCurrentUser } from '@/lib/auth/session';
import { swipePushUnsubscribeAction } from './push-actions';
import { IncomingCall } from '@/components/calls/IncomingCall';
import { acceptCallAction, currentCallAction, declineCallAction } from './call-actions';
import { OldAppSlot } from '@/components/install/OldAppSlot';
import { ShellFrame } from '@/components/shell/ShellFrame';
import { installName, onShellHost } from '@/lib/shell-request';
import { requestWebapp } from '@/lib/webapp-request';
import { BRAND } from '@/lib/brand';
import { webappMetadata, webappOrigin } from '@/lib/webapp-seo';

type LayoutProps = { children: ReactNode; params: Promise<{ locale: string }> };

/** The two answers a ring has: the app is this folder's, so the browser cannot name another. */
const ringActions = {
  accept: acceptCallAction,
  decline: declineCallAction,
  current: currentCallAction,
};

export async function generateMetadata({ params }: LayoutProps): Promise<Metadata> {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Swipe' });
  const title = t('metaTitle');
  return {
    ...(await webappMetadata({
      app: 'swipe',
      locale,
      title,
      description: t('metaDescription'),
    })),
    // Relative URLs (canonical, images) resolve on Swipe's own host.
    metadataBase: new URL(webappOrigin('swipe')),
    title: { absolute: title, template: `%s · ${BRAND.name}` },
    // Indexed (owner's choice, 2026-11-09); the account-only pages (deck, photos, matches) opt out.
    robots: { index: true, follow: true, 'max-image-preview': 'large' },
    // Sexual content between adults: Google's label, so SafeSearch filters it as it must.
    other: {
      rating: 'adult',
      ...NEOQLICK_EXOCLICK_VERIFICATION,
    },
    icons: BRAND.icons,
    ...(await installName('Swipe')),
  };
}

/** Swipe's own frame (swipe.neoqlick.com): its colours and the Neoqlick logo, no site header. */
export default async function SwipeLayout({ children, params }: LayoutProps) {
  const locale = resolveCruisingLocale((await params).locale);
  setRequestLocale(locale);
  const user = await getCurrentUser();
  // The menu's user card: the profile once entered (with a profile), and the verified badge.
  let entered = false;
  let verified = false;
  if (user) {
    try {
      const status = await getSwipeStatus();
      entered = status.allowed && status.profile !== null;
      verified = status.verification.status === 'APPROVED';
    } catch {
      // The frame still works when Swipe's state can't be read.
    }
  }

  if (await onShellHost()) {
    return (
      <ClientMessages base={SHELL_BASE_NAMESPACES} extra={APP_NAMESPACES.swipe}>
        <WebappProvider app={null}>
          <ShellFrame app="swipe" locale={locale} user={user} entered={entered} verified={verified}>
            {children}
          </ShellFrame>
          {entered ? <IncomingCall app="swipe" locale={locale} actions={ringActions} /> : null}
        </WebappProvider>
      </ClientMessages>
    );
  }

  const config = swipeMenu(locale, { signedIn: Boolean(user), entered });
  const webapp = (await requestWebapp()) === 'swipe' ? 'swipe' : null;

  return (
    <ClientMessages extra={APP_NAMESPACES.swipe}>
      <WebappProvider app={webapp}>
        {/* The offline page, on the app's own host only. */}
        {webapp ? <AppServiceWorker script="/swipe-sw.js" /> : null}
        {webapp && user ? <PushSignOut unsubscribeAction={swipePushUnsubscribeAction} /> : null}
        {entered ? <IncomingCall app="swipe" locale={locale} actions={ringActions} /> : null}
        <AppFrame
          header={
            <AppHeader
              app="swipe"
              locale={locale}
              config={config}
              user={user}
              verified={verified}
              adult
              locales={appLocales('swipe')}
              bell={
                entered ? (
                  <BellSlot app="swipe" locale={locale} onHost={webapp === 'swipe'} />
                ) : null
              }
            />
          }
          notice={webapp ? <OldAppSlot locale={locale} /> : null}
          footer={<AppFooter app="swipe" locale={locale} />}
          tabbar={config.tabs?.length ? <SwipeTabBar items={config.tabs} /> : undefined}
        >
          {children}
        </AppFrame>
      </WebappProvider>
    </ClientMessages>
  );
}
