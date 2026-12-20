import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/app/PageHeader';
import styles from '@/components/app/app.module.css';
import { NotificationsMatrix } from '@/components/notifications/NotificationsMatrix';
import { PushDevices } from '@/components/notifications/PushDevices';
import { resolveCruisingLocale } from '@/i18n/locale';
import { accountApps } from '@/lib/api/auth';
import { getCruisingStatus } from '@/lib/api/cruising';
import { getCruisingVisits } from '@/lib/api/cruising-notifications';
import { getNotificationPreferences, getPushDevices } from '@/lib/api/notifications';
import { getSwipeStatus } from '@/lib/api/swipe';
import { requireUser } from '@/lib/auth/session';
import { API_APPS } from '@/lib/notifications';

/**
 * Every optional email of every app the person uses and the notification centre's settings, in
 * one form with one save: per app its emails and a table of events with a "Centre" and a "Push"
 * switch each, then quiet hours and the daily limit; below it, each app's push (off only from
 * here) and the devices with "Remove". Turning push on for a device stays in each app (its
 * service worker).
 */
export default async function AccountNotificationsPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const locale = resolveCruisingLocale((await params).locale);
  await requireUser(locale);
  const t = await getTranslations({ locale, namespace: 'AccountSite' });

  const apps = new Set((await accountApps().catch(() => ({ items: [] }))).items.map((a) => a.app));
  const [cruising, visits, swipe, preferences, push] = await Promise.all([
    apps.has('cruising') ? getCruisingStatus().catch(() => null) : null,
    apps.has('cruising') ? getCruisingVisits().catch(() => null) : null,
    apps.has('swipe') ? getSwipeStatus().catch(() => null) : null,
    getNotificationPreferences().catch(() => null),
    getPushDevices().catch(() => null),
  ]);
  const centreApps = API_APPS.filter((app) => preferences?.kinds.some((kind) => kind.app === app));
  const emails = {
    cruising: cruising
      ? {
          emailAlerts: cruising.emailAlerts,
          favoriteEmails: cruising.favoriteEmails,
          showVisits: visits ? visits.showVisits : null,
        }
      : null,
    swipe: swipe?.profile ? { emailAlerts: swipe.profile.emailAlerts } : null,
  };
  const nothing = !cruising && !swipe?.profile && centreApps.length === 0;
  const hasEmails = Boolean(emails.cruising || emails.swipe);

  return (
    <div className={styles.stack}>
      {/* Push, explained once: what it is, where it is turned on, what it never says. */}
      <PageHeader title={t('nav.notifications')} lead={t('notifications.lead')}>
        <p className={styles.muted}>{t('notifications.push')}</p>
      </PageHeader>
      {nothing ? <p className={styles.muted}>{t('notifications.none')}</p> : null}

      {preferences || hasEmails ? (
        <>
          <NotificationsMatrix
            locale={locale}
            preferences={preferences}
            apps={centreApps}
            emails={emails}
          />
          {preferences ? (
            <PushDevices
              locale={locale}
              preferences={preferences}
              apps={centreApps}
              devices={push?.devices ?? null}
            />
          ) : null}
        </>
      ) : null}
    </div>
  );
}
