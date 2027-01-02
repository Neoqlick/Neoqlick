import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { NEOQLICK_EXOCLICK_VERIFICATION } from '@/lib/neoqlick-exoclick';
import type { ReactNode } from 'react';
import { APP_NAMESPACES, ClientMessages } from '@/i18n/ClientMessages';
import { SHELL_BASE_NAMESPACES } from '@/i18n/client-namespaces';
import { AppHeader } from '@/components/layout/AppHeader';
import { AppFrame } from '@/components/layout/AppFrame';
import { AppFooter } from '@/components/layout/AppFooter';
import { Button } from '@/components/ui/Button';
import { cruisingMenu } from '@/lib/app-menus';
import { CruisingServiceWorker } from '@/components/cruising/CruisingServiceWorker';
import { BellSlot } from '@/components/notifications/BellSlot';
import { PushSignOut } from '@/components/notifications/PushSignOut';
import { WebappProvider } from '@/i18n/navigation';
import { resolveCruisingLocale } from '@/i18n/locale';
import { CRUISING_LOCALES } from '@/i18n/routing';
import { getCruisingStatus } from '@/lib/api/cruising';
import { getCurrentUser } from '@/lib/auth/session';
import { cruisingPushUnsubscribeAction } from './push-actions';
import { BRAND } from '@/lib/brand';
import { OldAppSlot } from '@/components/install/OldAppSlot';
import { ShellFrame } from '@/components/shell/ShellFrame';
import { IncomingCall } from '@/components/calls/IncomingCall';
import { acceptCallAction, currentCallAction, declineCallAction } from './call-actions';
import { installName, onShellHost } from '@/lib/shell-request';
import { requestWebapp } from '@/lib/webapp-request';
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
  const t = await getTranslations({ locale, namespace: 'Cruising' });
  const title = t('metaTitle');
  return {
    ...(await webappMetadata({
      app: 'cruising',
      locale,
      title,
      description: t('metaDescription'),
    })),
    // Relative URLs (canonical, images) resolve on Cruising's own host.
    metadataBase: new URL(webappOrigin('cruising')),
    title: { absolute: title, template: `%s · ${BRAND.name}` },
    // Indexed; the account-only pages (new, my-spots) opt out.
    robots: { index: true, follow: true, 'max-image-preview': 'large' },
    // Content for adults: Google's label on every page; the public pages that are not explicit take
    // it off themselves (`lib/adult-label.ts`).
    other: { rating: 'adult', ...NEOQLICK_EXOCLICK_VERIFICATION },
    // Neoqlick's favicons and home screen icon.
    icons: BRAND.icons,
    applicationName: 'Cruising',
    ...(await installName('Cruising')),
  };
}

/** Cruising's own frame (cruising.neoqlick.com): its colours and the Neoqlick logo. */
export default async function CruisingLayout({ children, params }: LayoutProps) {
  const locale = resolveCruisingLocale((await params).locale);
  setRequestLocale(locale);
  const t = await getTranslations({ locale, namespace: 'Cruising' });
  const user = await getCurrentUser();
  // Messages and the profile are for members who have entered (and aren't suspended).
  let entered = false;
  let verified = false;
  if (user) {
    try {
      const status = await getCruisingStatus();
      entered = status.allowed;
      verified = status.verified;
    } catch {
      // The frame still works when Cruising's state can't be read.
    }
  }

  if (await onShellHost()) {
    return (
      <ClientMessages base={SHELL_BASE_NAMESPACES} extra={APP_NAMESPACES.cruising}>
        <WebappProvider app={null}>
          <ShellFrame
            app="cruising"
            locale={locale}
            user={user}
            entered={entered}
            verified={verified}
          >
            {children}
          </ShellFrame>
          {entered ? <IncomingCall app="cruising" locale={locale} actions={ringActions} /> : null}
        </WebappProvider>
      </ClientMessages>
    );
  }

  const webapp = (await requestWebapp()) === 'cruising' ? 'cruising' : null;
  return (
    <ClientMessages extra={APP_NAMESPACES.cruising}>
      <WebappProvider app={webapp}>
        {/* The offline page and the app shell, on Cruising's own host only. */}
        {webapp ? <CruisingServiceWorker /> : null}
        {webapp && user ? <PushSignOut unsubscribeAction={cruisingPushUnsubscribeAction} /> : null}
        {entered ? <IncomingCall app="cruising" locale={locale} actions={ringActions} /> : null}
        <AppFrame
          header={
            <AppHeader
              app="cruising"
              locale={locale}
              config={cruisingMenu(locale, { signedIn: Boolean(user), entered })}
              user={user}
              verified={verified}
              adult
              locales={CRUISING_LOCALES}
              action={
                <Button href="/cruising/new" size="sm">
                  {t('nav.propose')}
                </Button>
              }
              bell={
                entered ? (
                  <BellSlot app="cruising" locale={locale} onHost={webapp === 'cruising'} />
                ) : null
              }
            />
          }
          notice={webapp ? <OldAppSlot locale={locale} /> : null}
          footer={<AppFooter app="cruising" locale={locale} />}
        >
          {children}
        </AppFrame>
      </WebappProvider>
    </ClientMessages>
  );
}
