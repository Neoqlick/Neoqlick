import { getTranslations } from 'next-intl/server';
import { ActionForm, FormCheckbox } from '@/components/app/ActionForm';
import { LeaveGuard } from '@/components/app/LeaveGuard';
import styles from '@/components/app/MeSections.module.css';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { OlderDevices } from '@/components/notifications/OlderDevices';
import { PushToggle } from '@/components/videochat/PushToggle';
import { getPushState } from '@/lib/api/notifications';
import { notificationsSectionAction } from '../../actions';
import {
  swipePushOffAction,
  swipePushStatusAction,
  swipePushSubscribeAction,
  swipePushUnsubscribeAction,
} from '../../push-actions';
import { loadSwipeMe, SwipeMeFrame, swipeMeMetadata } from '../shell';

export const generateMetadata = ({ params }: { params: Promise<{ locale: string }> }) =>
  swipeMeMetadata(params, 'notifications');

/** Notifications: the emails, and the push of this device. */
export default async function SwipeMeNotificationsPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const context = await loadSwipeMe(params, 'notifications');
  if (!context.ok) return context.gate;
  const { locale, status } = context;
  const t = await getTranslations({ locale, namespace: 'Swipe.me' });
  const tp = await getTranslations({ locale, namespace: 'Swipe.push' });
  const push = await getPushState('SWIPE');

  return (
    <SwipeMeFrame locale={locale} section="notifications">
      <section className={styles.panel} aria-labelledby="swipe-me-email">
        <h2 id="swipe-me-email" className={styles.panelTitle}>
          {t('notifications.emailTitle')}
        </h2>
        <ActionForm action={notificationsSectionAction} className={styles.form}>
          <input type="hidden" name="locale" value={locale} />
          <LeaveGuard message={t('leave')} />
          <FormCheckbox
            name="emailAlerts"
            label={t('notifications.emailAlerts')}
            hint={t('notifications.emailAlertsHint')}
            defaultChecked={status.profile.emailAlerts}
          />
          <SubmitButton pendingLabel={t('save.saving')}>{t('save.button')}</SubmitButton>
        </ActionForm>
      </section>
      {push ? (
        <section id="swipe-push" className={styles.panel} aria-labelledby="swipe-me-push">
          <h2 id="swipe-me-push" className={styles.panelTitle}>
            {tp('title')}
          </h2>
          <p className={styles.muted}>{tp('lead')}</p>
          <PushToggle
            publicKey={push.publicKey}
            pushOn={push.pushOn}
            statusAction={swipePushStatusAction}
            locale={locale}
            serviceWorker="/swipe-sw.js"
            namespace="Swipe.push"
            subscribeAction={swipePushSubscribeAction}
            unsubscribeAction={swipePushUnsubscribeAction}
            offAction={swipePushOffAction}
            shared={push.shared}
            older={<OlderDevices locale={locale} devices={push.older} />}
          />
        </section>
      ) : null}
    </SwipeMeFrame>
  );
}
