import '@/styles/globals.css';
import { getLocale } from 'next-intl/server';
import { NeoqlickNotFound } from '@/components/neoqlick/NeoqlickNotFound';
import { ClientMessages } from '@/i18n/ClientMessages';
import { cruisingLocaleOrDefault } from '@/i18n/locale';
import { HTML_LANG } from '@/i18n/routing';
import { BRAND } from '@/lib/brand';
import { requestHost } from '@/lib/request-host';
import { classifyHost } from '@/lib/hosts';
import { fontVariables } from './fonts';

// Every URL that matches no route, rendered on the server. The root layout is a passthrough, so
// this renders the whole document; the locale comes from the proxy (next-intl), or the default for
// paths it skips (e.g. unknown files).
export default async function RootNotFound() {
  const locale = cruisingLocaleOrDefault(await getLocale());
  const { kind } = classifyHost(await requestHost());

  return (
    <html lang={HTML_LANG[locale]} className={fontVariables}>
      <head>
        <meta name="color-scheme" content="light" />
        <meta name="theme-color" content={BRAND.chromeColor} />
        {BRAND.icons.icon.map((icon) => (
          <link
            key={icon.url}
            rel="icon"
            href={icon.url}
            sizes={'sizes' in icon ? icon.sizes : undefined}
            type={'type' in icon ? icon.type : undefined}
          />
        ))}
        <link rel="apple-touch-icon" href={BRAND.icons.apple} />
        {kind === 'shell' ? null : <link rel="manifest" href="/manifest.webmanifest" />}
      </head>
      <body>
        <ClientMessages locale={locale}>
          <NeoqlickNotFound locale={locale} account={kind !== 'account'} />
        </ClientMessages>
      </body>
    </html>
  );
}
