import { getTranslations } from 'next-intl/server';
import { ActionForm, FormCheckbox } from '@/components/app/ActionForm';
import adult from '@/components/adult/adult.module.css';
import { LeaveGuard } from '@/components/app/LeaveGuard';
import card from '@/components/cruising/CruisingCard.module.css';
import styles from '@/components/cruising/CruisingProfile.module.css';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { InstallApp } from '@/components/videochat/InstallApp';
import { OlderDevices } from '@/components/notifications/OlderDevices';
import { PushToggle } from '@/components/videochat/PushToggle';
import { getCruisingVisits } from '@/lib/api/cruising-notifications';
import { getPushState } from '@/lib/api/notifications';
import { onShellHost } from '@/lib/shell-request';
import { emailAlertsAction, favoriteSettingsAction } from '../../actions';
import {
  cruisingPushOffAction,
  cruisingPushStatusAction,
  cruisingPushSubscribeAction,
  cruisingPushUnsubscribeAction,
} from '../../push-actions';
import { visitsSettingsAction } from '../../notifications-actions';
import { loadMe, MeFrame, meMetadata } from '../shell';

export const generateMetadata = ({ params }: { params: Promise<{ locale: string }> }) =>
  meMetadata(params, 'notifications');

/** How Cruising reaches me: push on this device, favourites' alerts, emails and visits. */
export default async function CruisingMeNotificationsPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const context = await loadMe(params, 'notifications');
  if (!context.ok) return context.gate;
  const { locale, status } = context;
  const t = await getTranslations({ locale, namespace: 'Cruising.me' });
  const tf = await getTranslations({ locale, namespace: 'Cruising.meFavorites' });
  const tp = await getTranslations({ locale, namespace: 'Cruising.push' });
  const tvs = await getTranslations({ locale, namespace: 'Cruising.visits' });
  const visits = await getCruisingVisits().catch(() => null);
  const push = await getPushState('CRUISING');
  const panel = `${card.card} ${card.panel}`;

  return (
    <MeFrame
      locale={locale}
      status={status}
      section="notifications"
      title={t('sections.notifications')}
      lead={t('sectionLeads.notifications')}
    >
      <section className={panel} aria-labelledby="me-push">
        <h2 id="me-push" className={card.title}>
          {tp('title')}
        </h2>
        <p className={styles.muted}>{tp('lead')}</p>
        {push ? (
          <PushToggle
            publicKey={push.publicKey}
            pushOn={push.pushOn}
            statusAction={cruisingPushStatusAction}
            locale={locale}
            serviceWorker="/cruising-sw.js"
            namespace="Cruising.push"
            subscribeAction={cruisingPushSubscribeAction}
            unsubscribeAction={cruisingPushUnsubscribeAction}
            offAction={cruisingPushOffAction}
            shared={push.shared}
            older={<OlderDevices locale={locale} devices={push.older} />}
          />
        ) : (
          <p>{tp('unavailable')}</p>
        )}
      </section>

      <section id="me-favorites" className={panel} aria-labelledby="me-favorites-title">
        <h2 id="me-favorites-title" className={card.title}>
          {tf('title')}
        </h2>
        <ActionForm action={favoriteSettingsAction.bind(null, locale)} className={adult.form}>
          <LeaveGuard message={t('leave')} />
          <FormCheckbox
            id="me-favorite-alerts"
            name="favoriteAlerts"
            label={tf('alertsLabel')}
            hint={tf('alertsHint')}
            defaultChecked={status.favoriteAlerts}
          />
          <FormCheckbox
            id="me-favorite-emails"
            name="favoriteEmails"
            label={tf('emailsLabel')}
            hint={tf('emailsHint')}
            defaultChecked={status.favoriteEmails}
          />
          <SubmitButton variant="secondary" pendingLabel={t('saving')}>
            {t('save')}
          </SubmitButton>
        </ActionForm>
      </section>

      <section id="me-alerts" className={panel} aria-labelledby="me-alerts-title">
        <h2 id="me-alerts-title" className={card.title}>
          {t('alertsTitle')}
        </h2>
        <ActionForm action={emailAlertsAction.bind(null, locale)} className={adult.form}>
          <LeaveGuard message={t('leave')} />
          <FormCheckbox
            id="me-email-alerts"
            name="emailAlerts"
            label={t('alertsLabel')}
            hint={t('alertsHint')}
            defaultChecked={status.emailAlerts}
          />
          <SubmitButton variant="secondary" pendingLabel={t('saving')}>
            {t('save')}
          </SubmitButton>
        </ActionForm>
      </section>

      {visits ? (
        <section id="me-visits" className={panel} aria-labelledby="me-visits-title">
          <h2 id="me-visits-title" className={card.title}>
            {tvs('settingsTitle')}
          </h2>
          <ActionForm action={visitsSettingsAction.bind(null, locale)} className={adult.form}>
            <LeaveGuard message={t('leave')} />
            <FormCheckbox
              id="me-show-visits"
              name="showVisits"
              label={tvs('settingsLabel')}
              hint={tvs('settingsHint')}
              defaultChecked={visits.showVisits}
            />
            <SubmitButton variant="secondary" pendingLabel={t('saving')}>
              {t('save')}
            </SubmitButton>
          </ActionForm>
        </section>
      ) : null}

      {/* The app host has its own invitation, to install Neoqlick. */}
      {(await onShellHost()) ? null : <InstallApp className={panel} namespace="Cruising.install" />}
    </MeFrame>
  );
}
