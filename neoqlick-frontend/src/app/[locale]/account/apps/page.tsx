import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/app/PageHeader';
import styles from '@/components/app/app.module.css';
import { Card } from '@/components/ui/Card';
import { resolveCruisingLocale } from '@/i18n/locale';
import { siteLocale } from '@/i18n/routing';
import { accountApps } from '@/lib/api/auth';
import type { AccountApp } from '@/lib/api/types';
import { requireUser } from '@/lib/auth/session';
import { adminUrl, portalUrl } from '@/lib/portal-links';
import { webappUrl } from '@/lib/webapp-seo';
import { WEBAPPS } from '@/lib/webapps';
import { localeFor } from '@/lib/locales';

/** Every app the person uses, each with its link. */
export default async function AccountAppsPage({ params }: { params: Promise<{ locale: string }> }) {
  const locale = resolveCruisingLocale((await params).locale);
  await requireUser(locale);
  const t = await getTranslations({ locale, namespace: 'AccountSite' });
  const tapps = await getTranslations({ locale, namespace: 'AppSwitcher' });
  const { items: all } = await accountApps();
  const items = all.filter(
    (item) => item.app === 'admin' || WEBAPPS.some((app) => app === item.app),
  );

  const describe = (item: AccountApp) => {
    const app = WEBAPPS.find((name) => name === item.app);
    if (app) {
      const appLocale = localeFor(app, locale);
      return {
        name: tapps(`apps.${app}.name`),
        body: tapps(`apps.${app}.body`),
        href: webappUrl(app, appLocale),
      };
    }
    return { name: t('apps.admin'), body: t('apps.adminBody'), href: adminUrl(siteLocale(locale)) };
  };

  return (
    <div className={styles.stack}>
      <PageHeader title={t('nav.apps')} lead={t('apps.lead')} />
      {items.length === 0 ? <p className={styles.muted}>{t('apps.none')}</p> : null}
      <ul className={styles.cards}>
        {items.map((item) => {
          const shown = describe(item);
          return (
            <li key={item.app}>
              <Card bordered>
                <h2 className={styles.cardTitle}>
                  <a href={shown.href} className="link-alone">
                    {shown.name}
                  </a>
                </h2>
                <p className={styles.muted}>{shown.body}</p>
              </Card>
            </li>
          );
        })}
      </ul>
      <p>
        <a href={portalUrl(locale)} className="link-alone">
          {tapps('all')}
        </a>
      </p>
    </div>
  );
}
