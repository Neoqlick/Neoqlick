import { getTranslations } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { siteLocale, type AppLocale } from '@/i18n/routing';
import { appFooter } from '@/lib/app-menus';
import { env, legalOwner } from '@/lib/env';
import { portalUrl } from '@/lib/portal-links';
import { webappUrl } from '@/lib/webapp-seo';
import { switcherApps, type Webapp } from '@/lib/webapps';
import styles from './AppFrame.module.css';

type AppFooterProps = {
  app: Webapp;
  locale: AppLocale;
};

/**
 * Every web app's footer (architecture 6.6): "© year Neoqlick" and the app's links (its rules
 * and legal pages, the contact address), 14 px and slate above a hairline, and links to the portal
 * and the other apps (other hosts, so plain links that are not prefetched).
 */
export async function AppFooter({ app, locale }: AppFooterProps) {
  const intl = await getTranslations({ locale });
  // Keys come from `appFooter` (checked against en.json by app-menus.test.ts).
  const t = (key: string, values?: Record<string, string | number>) =>
    intl(key as never, values as never);
  const links = appFooter(app, {
    locale,
    siteUrl: env.SITE_URL,
    legal: Boolean(legalOwner),
  });
  const network = [
    { id: 'portal', href: portalUrl(locale), label: t('AppMenu.footer.portal') },
    ...switcherApps(app).map(({ app: other }) => ({
      id: other,
      // Cruising speaks all six languages, the other apps English and Spanish.
      href: webappUrl(other, other === 'cruising' ? locale : siteLocale(locale)),
      label: t(`AppSwitcher.apps.${other}.name`),
    })),
  ];
  // Server Component: rendered once per request, never re-rendered.
  // oxlint-disable-next-line react/purity
  const year = new Date().getFullYear();

  return (
    <footer className={styles.footer}>
      <div className={styles.footerInner}>
        <p className={styles.copyright}>{t('AppMenu.footer.copyright', { year })}</p>
        <nav aria-label={t('AppMenu.footer.label')}>
          <ul className={styles.links}>
            {links.map((item) => (
              <li key={item.id}>
                {item.external ? (
                  <a href={item.href} className={styles.link}>
                    {t(item.label)}
                  </a>
                ) : (
                  <Link href={item.href} className={styles.link}>
                    {t(item.label)}
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </nav>
        <nav aria-label={t('AppMenu.footer.appsLabel')}>
          <ul className={styles.links}>
            {network.map((item) => (
              <li key={item.id}>
                <a href={item.href} className={styles.link}>
                  {item.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </footer>
  );
}
