import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import type { ReactNode } from 'react';
import { IncomingCall } from '@/components/calls/IncomingCall';
import { ShellFrame } from '@/components/shell/ShellFrame';
import { ClientMessages } from '@/i18n/ClientMessages';
import { WebappProvider } from '@/i18n/navigation';
import { resolveCruisingLocale } from '@/i18n/locale';
import { appsOnce } from '@/lib/api/switcher';
import { getCurrentUser } from '@/lib/auth/session';
import { BRAND } from '@/lib/brand';
import { splitApps } from '@/lib/webapps';
import { installName, onShellHost } from '@/lib/shell-request';
import {
  acceptCallAction as acceptSwipeCall,
  currentCallAction as currentSwipeCall,
  declineCallAction as declineSwipeCall,
} from '../swipe/call-actions';
import {
  acceptCallAction as acceptCruisingCall,
  currentCallAction as currentCruisingCall,
  declineCallAction as declineCruisingCall,
} from '../cruising/call-actions';

type LayoutProps = { children: ReactNode; params: Promise<{ locale: string }> };

/**
 * The pages of the app host that are no app's (Chats and Create). The site's own description and
 * share card name the three apps, and these pages name none: they have their own and no card.
 */
export async function generateMetadata({ params }: LayoutProps): Promise<Metadata> {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Shell' });
  return {
    title: { default: BRAND.name, template: `%s · ${BRAND.name}` },
    description: t('description'),
    alternates: null,
    openGraph: null,
    twitter: null,
    robots: { index: false, follow: false },
    other: { rating: 'adult' },
    icons: BRAND.icons,
    ...(await installName(BRAND.name)),
  };
}

export default async function ShellLayout({ children, params }: LayoutProps) {
  if (!(await onShellHost())) notFound();
  const locale = resolveCruisingLocale((await params).locale);
  setRequestLocale(locale);
  const user = await getCurrentUser();
  // The apps the person has entered ring on these pages too (an app's own layout rings on its own).
  const yours = user ? (splitApps((await appsOnce().catch(() => null))?.items)?.entered ?? []) : [];
  return (
    <WebappProvider app={null}>
      <ShellFrame app={null} locale={locale} user={user}>
        {children}
      </ShellFrame>
      {yours.includes('swipe') || yours.includes('cruising') ? (
        // The ring's words alone: the site's base names the three apps, and Chats never tells a
        // person of one app about another.
        <ClientMessages base={['Calls.ring']}>
          {yours.includes('swipe') ? (
            <IncomingCall
              app="swipe"
              locale={locale}
              actions={{
                accept: acceptSwipeCall,
                decline: declineSwipeCall,
                current: currentSwipeCall,
              }}
            />
          ) : null}
          {yours.includes('cruising') ? (
            <IncomingCall
              app="cruising"
              locale={locale}
              actions={{
                accept: acceptCruisingCall,
                decline: declineCruisingCall,
                current: currentCruisingCall,
              }}
            />
          ) : null}
        </ClientMessages>
      ) : null}
    </WebappProvider>
  );
}
