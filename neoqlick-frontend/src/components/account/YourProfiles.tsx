import { getTranslations } from 'next-intl/server';
import styles from '@/components/app/app.module.css';
import { buttonClassName } from '@/components/ui/buttonStyles';
import { Card } from '@/components/ui/Card';
import type { AppLocale } from '@/i18n/routing';
import { profileCards } from '@/lib/account-profiles';
import type { AccountApp } from '@/lib/api/types';
import { webappOrigin, webappUrl } from '@/lib/webapp-seo';
import own from './YourProfiles.module.css';

/**
 * "Your profiles" (design "My profile", version 3): one card per app the person entered, with a
 * link to edit it where it is edited today and, when the app has a profile address, one to see it;
 * the apps not entered come apart and quiet, as a plain list.
 */
export async function YourProfilesSection({
  locale,
  username,
  apps,
}: {
  locale: AppLocale;
  username: string | null;
  apps: readonly Pick<AccountApp, 'app'>[];
}) {
  const t = await getTranslations({ locale, namespace: 'AccountSite.profile' });
  const tapps = await getTranslations({ locale, namespace: 'AppSwitcher' });
  const { entered, others } = profileCards({
    apps,
    username,
    locale,
    pageUrl: webappUrl,
    originOf: webappOrigin,
  });
  return (
    <section className={styles.panel} aria-labelledby="account-profiles-title">
      <h2 id="account-profiles-title" className={styles.panelTitle}>
        {t('profilesTitle')}
      </h2>
      <p className={styles.muted}>{t('profilesLead')}</p>
      {entered.length === 0 ? (
        <p className={styles.muted}>{t('profilesNone')}</p>
      ) : (
        <ul className={own.list}>
          {entered.map((card) => {
            const app = tapps(`apps.${card.app}.name`);
            return (
              <Card as="li" compact tone="blush" key={card.app} className={own.card}>
                <h3 className={own.name}>{app}</h3>
                <p className={own.body}>{tapps(`apps.${card.app}.body`)}</p>
                <div className={own.links}>
                  <a className={buttonClassName({ variant: 'secondary' })} href={card.editHref}>
                    {t('edit', { app })}
                  </a>
                  {card.seeHref ? (
                    <a className={buttonClassName({ variant: 'link' })} href={card.seeHref}>
                      {t('see')}
                      <span className={own.srOnly}> ({app})</span>
                    </a>
                  ) : null}
                </div>
              </Card>
            );
          })}
        </ul>
      )}
      {others.length > 0 ? (
        <div className={own.others}>
          <h3 className={own.othersTitle}>{t('otherTitle')}</h3>
          <p className={styles.muted}>{t('otherLead')}</p>
          <ul className={own.othersList}>
            {others.map((other) => (
              <li key={other.app} className={own.other}>
                <a href={other.href}>{tapps(`apps.${other.app}.name`)}</a>
                <span className={own.otherBody}> &middot; {tapps(`apps.${other.app}.body`)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
