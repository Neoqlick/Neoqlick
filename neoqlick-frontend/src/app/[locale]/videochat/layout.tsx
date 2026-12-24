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
import { videochatMenu } from '@/lib/app-menus';
import { WebappProvider } from '@/i18n/navigation';
import { resolveCruisingLocale } from '@/i18n/locale';
import { appLocales } from '@/lib/locales';
import { getVideochatStatus } from '@/lib/api/videochat';
import { getCurrentUser } from '@/lib/auth/session';
import { pushUnsubscribeAction } from './push-actions';
import { OldAppSlot } from '@/components/install/OldAppSlot';
import { ShellFrame } from '@/components/shell/ShellFrame';
import { installName, onShellHost } from '@/lib/shell-request';
import { requestWebapp } from '@/lib/webapp-request';
import { BRAND } from '@/lib/brand';
import { webappMetadata, webappOrigin } from '@/lib/webapp-seo';

type LayoutProps = { children: ReactNode; params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: LayoutProps): Promise<Metadata> {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Videochat' });
  const title = t('metaTitle');
  return {
    ...(await webappMetadata({
      app: 'videochat',
      locale,
      title,
      description: t('metaDescription'),
    })),
    // Relative URLs (canonical, images) resolve on the video chat's own host.
    metadataBase: new URL(webappOrigin('videochat')),
    title: { absolute: title, template: `%s · ${BRAND.name}` },
    // Public pages are indexed; the account-only ones (room, contacts, My profile) opt out.
    robots: { index: true, follow: true, 'max-image-preview': 'large' },
    other: {
      // Live video between adults: Google's label on every page; the landing and the rules are not
      // explicit and take it off themselves (`lib/adult-label.ts`).
      rating: 'adult',
      ...NEOQLICK_EXOCLICK_VERIFICATION,
    },
    icons: BRAND.icons,
    // Installed on a phone it opens as its own app (manifest: app/manifest.ts on this host).
    ...(await installName('Videochat')),
  };
}

/** The video chat's own frame (videochat.neoqlick.com): Neoqlick's light colours, no site header or footer. */
export default async function VideochatLayout({ children, params }: LayoutProps) {
  const locale = resolveCruisingLocale((await params).locale);
  setRequestLocale(locale);
  const user = await getCurrentUser();
  // The menu's user card: the profile once entered (with a profile), and the verified badge.
  let entered = false;
  let verified = false;
  if (user) {
    try {
      const status = await getVideochatStatus();
      entered = status.allowed && status.profile !== null;
      verified = status.verification.status === 'APPROVED';
    } catch {
      // The frame still works when the video chat's state can't be read.
    }
  }

  if (await onShellHost()) {
    return (
      <ClientMessages base={SHELL_BASE_NAMESPACES} extra={APP_NAMESPACES.videochat}>
        <WebappProvider app={null}>
          <ShellFrame
            app="videochat"
            locale={locale}
            user={user}
            entered={entered}
            verified={verified}
          >
            {children}
          </ShellFrame>
        </WebappProvider>
      </ClientMessages>
    );
  }

  const webapp = (await requestWebapp()) === 'videochat' ? 'videochat' : null;

  return (
    <ClientMessages extra={APP_NAMESPACES.videochat}>
      <WebappProvider app={webapp}>
        {/* The offline page, on the app's own host only. */}
        {webapp ? <AppServiceWorker script="/videochat-sw.js" /> : null}
        {webapp && user ? <PushSignOut unsubscribeAction={pushUnsubscribeAction} /> : null}
        <AppFrame
          header={
            <AppHeader
              app="videochat"
              locale={locale}
              config={videochatMenu(locale, { signedIn: Boolean(user), entered })}
              user={user}
              verified={verified}
              adult
              locales={appLocales('videochat')}
              bell={
                entered ? (
                  <BellSlot app="videochat" locale={locale} onHost={webapp === 'videochat'} />
                ) : null
              }
            />
          }
          notice={webapp ? <OldAppSlot locale={locale} /> : null}
          footer={<AppFooter app="videochat" locale={locale} />}
        >
          {children}
        </AppFrame>
      </WebappProvider>
    </ClientMessages>
  );
}
