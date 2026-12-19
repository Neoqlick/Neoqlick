import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { AppShell } from '@/components/layout/AppShell';
import { PageHeader } from '@/components/app/PageHeader';
import { Alert } from '@/components/ui/Alert';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { buttonClassName } from '@/components/ui/buttonStyles';
import { logoutAction } from '@/lib/auth/actions';
import { accountUrl } from '@/lib/account-links';
import { getTwoFactorStatus } from '@/lib/api/auth';
import { WebappProvider } from '@/i18n/navigation';
import { resolveLocale } from '@/i18n/locale';
import { requireUser } from '@/lib/auth/session';

type LayoutProps = { children: ReactNode; params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: LayoutProps): Promise<Metadata> {
  const locale = resolveLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Admin' });
  return { title: t('title'), robots: { index: false, follow: false } };
}

/** Neoqlick's moderation panel (admin.neoqlick.com): only administrators enter. */
export default async function AdminLayout({ children, params }: LayoutProps) {
  const locale = resolveLocale((await params).locale);
  const user = await requireUser(locale, `/${locale}/admin`);
  const t = await getTranslations({ locale, namespace: 'Admin' });
  const ta = await getTranslations({ locale, namespace: 'App' });

  // Anyone else is told so and can sign out (no redirect: the admin host's home is this panel).
  if (user.role !== 'ADMIN') {
    return (
      <main id="app-main">
        <PageHeader title={t('title')} />
        <Alert tone="error">{t('forbidden')}</Alert>
        <form action={logoutAction}>
          <input type="hidden" name="locale" value={locale} />
          <SubmitButton variant="secondary">{ta('logout')}</SubmitButton>
        </form>
      </main>
    );
  }

  const tf = await getTranslations({ locale, namespace: 'TwoFactor' });
  const twoFactor = await getTwoFactorStatus();

  // The API refuses admin calls until two-step verification is on: only a notice is shown until
  // then (whatever admin URL was opened), with the way to the account site's setup.
  if (twoFactor.required && !twoFactor.enabled) {
    return (
      <AppShell locale={locale} user={user} areaLabel={t('title')} items={[]}>
        <Alert tone="info">{tf('requiredNotice')}</Alert>
        <p>
          <a className={buttonClassName({})} href={accountUrl(locale, '/security#two-factor')}>
            {tf('start')}
          </a>
        </p>
      </AppShell>
    );
  }

  // On the admin host the panel's addresses drop `admin` (`/users`): the nav's current page is
  // compared with the path the browser shows.
  const items = [
    { href: '/', label: t('nav.home'), exact: true },
    { href: '/adult', label: t('nav.adult') },
    { href: '/users', label: t('nav.users') },
    { href: '/videochat', label: t('nav.videochat') },
    { href: '/swipe', label: t('nav.swipe') },
    { href: '/cruising', label: t('nav.cruising') },
  ];

  return (
    <WebappProvider app="admin">
      <AppShell locale={locale} user={user} areaLabel={t('title')} items={items} width="wide">
        {children}
      </AppShell>
    </WebappProvider>
  );
}
