import '@/styles/globals.css';
import type { Metadata, Viewport } from 'next';
import { connection } from 'next/server';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import type { ReactNode } from 'react';
import { ErrorReporter } from '@/components/layout/ErrorReporter';
import { ClientMessages } from '@/i18n/ClientMessages';
import { SHELL_BASE_NAMESPACES } from '@/i18n/client-namespaces';
import { resolveCruisingLocale } from '@/i18n/locale';
import { HTML_LANG, OG_LOCALES } from '@/i18n/routing';
import { BRAND } from '@/lib/brand';
import { env } from '@/lib/env';
import { localeAlternates } from '@/lib/seo';
import { onShellHost } from '@/lib/shell-request';
import { fontVariables } from '../fonts';

type LayoutProps = { children: ReactNode; params: Promise<{ locale: string }> };

/** Built ahead in English and Spanish; the other five languages render on demand. */
export function generateStaticParams() {
  return [{ locale: 'en' }, { locale: 'es' }];
}

export async function generateMetadata({ params }: LayoutProps): Promise<Metadata> {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Metadata' });

  return {
    metadataBase: new URL(env.SITE_URL),
    title: { default: t('defaultTitle'), template: `%s · ${t('siteName')}` },
    description: t('description'),
    alternates: localeAlternates(locale),
    openGraph: {
      type: 'website',
      siteName: t('siteName'),
      title: t('ogTitle'),
      description: t('ogDescription'),
      url: `/${locale}`,
      locale: OG_LOCALES[locale],
      images: [BRAND.ogImage],
    },
    twitter: { card: 'summary_large_image' },
    icons: BRAND.icons,
  };
}

/**
 * Light-only browser chrome colour. The app host is installed as an app, so it draws to the edges of
 * the screen and its frame keeps clear of them: without `cover` an iPhone answers 0 for every
 * safe-area inset, and the bar ends up under the home indicator.
 */
export async function generateViewport(): Promise<Viewport> {
  return {
    themeColor: BRAND.chromeColor,
    colorScheme: 'light',
    ...((await onShellHost()) ? { viewportFit: 'cover' } : {}),
  };
}

export default async function LocaleLayout({ children, params }: LayoutProps) {
  // Every page renders per request: its scripts carry the response's CSP nonce, which the proxy
  // makes for each one. A prerendered page would have none.
  await connection();
  const locale = resolveCruisingLocale((await params).locale);
  setRequestLocale(locale);

  return (
    <html lang={HTML_LANG[locale]} className={fontVariables}>
      <body>
        <ClientMessages base={(await onShellHost()) ? SHELL_BASE_NAMESPACES : undefined}>
          {children}
        </ClientMessages>
        <ErrorReporter />
      </body>
    </html>
  );
}
