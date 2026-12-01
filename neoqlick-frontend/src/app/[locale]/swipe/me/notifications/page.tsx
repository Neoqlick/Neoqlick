import { getTranslations } from 'next-intl/server';
import { ActionForm, FormCheckbox } from '@/components/app/ActionForm';
import { LeaveGuard } from '@/components/app/LeaveGuard';
import styles from '@/components/swipe/SwipeMe.module.css';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { PushToggle } from '@/components/videochat/PushToggle';
import { getSwipePushKey } from '@/lib/api/swipe';
import {
  notificationsSectionAction,
  swipePushSubscribeAction,
  swipePushUnsubscribeAction,
} from '../../actions';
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
  const pushKey = await getSwipePushKey()
    .then((result) => result.publicKey)
    .catch(() => null);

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
            className={styles.check}
            name="emailAlerts"
            label={t('notifications.emailAlerts')}
            hint={t('notifications.emailAlertsHint')}
            defaultChecked={status.profile.emailAlerts}
          />
          <SubmitButton pendingLabel={t('save.saving')}>{t('save.button')}</SubmitButton>
        </ActionForm>
      </section>
      {pushKey ? (
        <section id="swipe-push" className={styles.panel} aria-labelledby="swipe-me-push">
          <h2 id="swipe-me-push" className={styles.panelTitle}>
            {tp('title')}
          </h2>
          <p className={styles.muted}>{tp('lead')}</p>
          <PushToggle
            publicKey={pushKey}
            locale={locale}
            serviceWorker="/swipe-sw.js"
            namespace="Swipe.push"
            subscribeAction={swipePushSubscribeAction}
            unsubscribeAction={swipePushUnsubscribeAction}
          />
        </section>
      ) : null}
    </SwipeMeFrame>
  );
}
