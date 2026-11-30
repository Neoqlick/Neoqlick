import '@/styles/globals.css';
import { getLocale } from 'next-intl/server';
import { NeoqlickNotFound } from '@/components/neoqlick/NeoqlickNotFound';
import { ClientMessages } from '@/i18n/ClientMessages';
import { cruisingLocaleOrDefault } from '@/i18n/locale';
import { BRAND } from '@/lib/brand';
import { requestHost } from '@/lib/request-host';
import { THEME_COLORS, themeAttribute } from '@/lib/theme';
import { getTheme } from '@/lib/theme-server';
import { classifyHost } from '@/lib/hosts';
import { fontVariables } from './fonts';

// Every URL that matches no route, rendered on the server. The root layout is a passthrough, so
// this renders the whole document; the locale comes from the proxy (next-intl), or the default for
// paths it skips (e.g. unknown files).
export default async function RootNotFound() {
  const locale = cruisingLocaleOrDefault(await getLocale());
  const { kind } = classifyHost(await requestHost());
  const choice = await getTheme();
  const theme = themeAttribute(choice);

  return (
    <html lang={locale} className={fontVariables} data-theme={theme}>
      <head>
        {/* A not-found file cannot export a viewport: the browser colour is set here. */}
        {choice === 'system' ? (
          <>
            <meta name="color-scheme" content="light dark" />
            <meta
              name="theme-color"
              content={THEME_COLORS.light}
              media="(prefers-color-scheme: light)"
            />
            <meta
              name="theme-color"
              content={THEME_COLORS.dark}
              media="(prefers-color-scheme: dark)"
            />
          </>
        ) : (
          <>
            <meta name="color-scheme" content={choice} />
            <meta name="theme-color" content={THEME_COLORS[choice]} />
          </>
        )}
        <link rel="icon" href={BRAND.icons.icon[0].url} sizes="any" />
        <link rel="icon" href={BRAND.icons.icon[1].url} type="image/svg+xml" />
      </head>
      <body>
        <ClientMessages locale={locale}>
          <NeoqlickNotFound locale={locale} account={kind !== 'account'} />
        </ClientMessages>
      </body>
    </html>
  );
}
