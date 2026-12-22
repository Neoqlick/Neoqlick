import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import type { ReactNode } from 'react';
import { ShellFrame } from '@/components/shell/ShellFrame';
import { WebappProvider } from '@/i18n/navigation';
import { resolveCruisingLocale } from '@/i18n/locale';
import { getCurrentUser } from '@/lib/auth/session';
import { BRAND } from '@/lib/brand';
import { installName, onShellHost } from '@/lib/shell-request';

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
  return (
    <WebappProvider app={null}>
      <ShellFrame app={null} locale={locale} user={await getCurrentUser()}>
        {children}
      </ShellFrame>
    </WebappProvider>
  );
}
