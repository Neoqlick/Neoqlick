import '@/styles/globals.css';
import type { Metadata, Viewport } from 'next';
import { connection } from 'next/server';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import type { ReactNode } from 'react';
import { ErrorReporter } from '@/components/layout/ErrorReporter';
import { ClientMessages } from '@/i18n/ClientMessages';
import { resolveCruisingLocale } from '@/i18n/locale';
import { OG_LOCALES } from '@/i18n/routing';
import { BRAND } from '@/lib/brand';
import { env } from '@/lib/env';
import { localeAlternates } from '@/lib/seo';
import { themeAttribute, themeViewport } from '@/lib/theme';
import { getTheme } from '@/lib/theme-server';
import { fontVariables } from '../fonts';

type LayoutProps = { children: ReactNode; params: Promise<{ locale: string }> };

/** Built ahead in English and Spanish; the other four languages render on demand. */
export function generateStaticParams() {
  return [{ locale: 'en' }, { locale: 'es' }];
}

export async function generateMetadata({ params }: LayoutProps): Promise<Metadata> {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Metadata' });

  return {
    metadataBase: new URL(env.SITE_URL),
    title: { default: t('defaultTitle'), template: `%s — ${t('siteName')}` },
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

/** The browser's own colour follows the theme: the person's choice, else one per scheme. */
export async function generateViewport(): Promise<Viewport> {
  return themeViewport(await getTheme());
}

export default async function LocaleLayout({ children, params }: LayoutProps) {
  // Every page renders per request: its scripts carry the response's CSP nonce, which the proxy
  // makes for each one (architecture 6.4). A prerendered page would have none.
  await connection();
  const locale = resolveCruisingLocale((await params).locale);
  setRequestLocale(locale);
  // The theme is the person's cookie: it is on <html> from the first byte, so nothing flashes and
  // no script is needed (the pages are all rendered per request anyway, see `connection()`).
  const theme = themeAttribute(await getTheme());

  return (
    <html lang={locale} className={fontVariables} data-theme={theme}>
      <body>
        <ClientMessages>{children}</ClientMessages>
        <ErrorReporter />
      </body>
    </html>
  );
}
