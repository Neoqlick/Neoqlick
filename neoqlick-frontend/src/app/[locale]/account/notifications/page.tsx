import { getTranslations } from 'next-intl/server';
import { ActionForm, FormCheckbox } from '@/components/app/ActionForm';
import { PageHeader } from '@/components/app/PageHeader';
import styles from '@/components/app/app.module.css';
import { CentreSettings } from '@/components/notifications/CentreSettings';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { resolveCruisingLocale } from '@/i18n/locale';
import { accountApps } from '@/lib/api/auth';
import { getCruisingStatus } from '@/lib/api/cruising';
import { getCruisingVisits } from '@/lib/api/cruising-notifications';
import { getNotificationPreferences, getPushDevices } from '@/lib/api/notifications';
import { getSwipeStatus } from '@/lib/api/swipe';
import { requireUser } from '@/lib/auth/session';
import { API_APPS } from '@/lib/notifications';
import { cruisingNotificationsAction, swipeNotificationsAction } from '../actions';

/**
 * Every optional email of every app the person uses and the notification centre's settings, in
 * one place: per app the push switch (off only from here) and the centre and push switch of each
 * kind, quiet hours (off until turned on), the daily limit and the devices with "Remove". Turning
 * push on for a device stays in each app (its service worker).
 */
export default async function AccountNotificationsPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const locale = resolveCruisingLocale((await params).locale);
  await requireUser(locale);
  const t = await getTranslations({ locale, namespace: 'AccountSite' });
  const tc = await getTranslations({ locale, namespace: 'Common' });
  const tapps = await getTranslations({ locale, namespace: 'AppSwitcher' });

  const apps = new Set((await accountApps().catch(() => ({ items: [] }))).items.map((a) => a.app));
  const [cruising, visits, swipe, preferences, push] = await Promise.all([
    apps.has('cruising') ? getCruisingStatus().catch(() => null) : null,
    apps.has('cruising') ? getCruisingVisits().catch(() => null) : null,
    apps.has('swipe') ? getSwipeStatus().catch(() => null) : null,
    getNotificationPreferences().catch(() => null),
    getPushDevices().catch(() => null),
  ]);
  const centreApps = API_APPS.filter((app) => preferences?.kinds.some((kind) => kind.app === app));
  const save = <SubmitButton pendingLabel={tc('saving')}>{tc('save')}</SubmitButton>;
  const nothing = !cruising && !swipe?.profile && centreApps.length === 0;

  return (
    <div className={styles.stack}>
      <PageHeader title={t('nav.notifications')} lead={t('notifications.lead')} />
      {nothing ? <p className={styles.muted}>{t('notifications.none')}</p> : null}

      {cruising ? (
        <section className={styles.panel}>
          <h2 className={styles.panelTitle}>{tapps('apps.cruising.name')}</h2>
          <ActionForm
            action={cruisingNotificationsAction.bind(null, locale)}
            className={`${styles.form} ${styles.formNarrow}`}
          >
            <FormCheckbox
              name="emailAlerts"
              label={t('notifications.cruisingEmailAlerts')}
              defaultChecked={cruising.emailAlerts}
            />
            <FormCheckbox
              name="favoriteEmails"
              label={t('notifications.cruisingFavoriteEmails')}
              defaultChecked={cruising.favoriteEmails}
            />
            <FormCheckbox
              name="showVisits"
              label={t('notifications.cruisingShowVisits')}
              defaultChecked={visits?.showVisits ?? false}
            />
            <div className={styles.actions}>{save}</div>
          </ActionForm>
        </section>
      ) : null}

      {swipe?.profile ? (
        <section className={styles.panel}>
          <h2 className={styles.panelTitle}>{tapps('apps.swipe.name')}</h2>
          <ActionForm
            action={swipeNotificationsAction.bind(null, locale)}
            className={`${styles.form} ${styles.formNarrow}`}
          >
            <FormCheckbox
              name="emailAlerts"
              label={t('notifications.swipeEmailAlerts')}
              defaultChecked={swipe.profile.emailAlerts}
            />
            <div className={styles.actions}>{save}</div>
          </ActionForm>
        </section>
      ) : null}

      {preferences ? (
        <CentreSettings
          locale={locale}
          preferences={preferences}
          apps={centreApps}
          devices={push?.devices ?? null}
        />
      ) : null}

      <p className={styles.muted}>{t('notifications.push')}</p>
    </div>
  );
}
