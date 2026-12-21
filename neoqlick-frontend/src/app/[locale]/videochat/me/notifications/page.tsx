import { getTranslations } from 'next-intl/server';
import { ActionForm, FormCheckbox } from '@/components/app/ActionForm';
import { LeaveGuard } from '@/components/app/LeaveGuard';
import styles from '@/components/app/MeSections.module.css';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { OlderDevices } from '@/components/notifications/OlderDevices';
import { PushToggle } from '@/components/videochat/PushToggle';
import { getPushState } from '@/lib/api/notifications';
import { notificationsSectionAction } from '../../me-actions';
import { loadVideochatMe, VideochatMeFrame, videochatMeMetadata } from '../shell';

type PageProps = { params: Promise<{ locale: string }> };

export const generateMetadata = ({ params }: PageProps) =>
  videochatMeMetadata(params, 'notifications');

/** Notifications: the push of this device, and the peak time alerts. Both need the push keys. */
export default async function VideochatMeNotificationsPage({ params }: PageProps) {
  const { locale, status } = await loadVideochatMe(params, 'notifications');
  const t = await getTranslations({ locale, namespace: 'Videochat.me' });
  const tp = await getTranslations({ locale, namespace: 'Videochat.push' });
  const push = await getPushState('VIDEOCHAT');

  return (
    <VideochatMeFrame locale={locale} section="notifications" accepted={status.onboarded}>
      {push ? (
        <>
          <section id="videochat-push" className={styles.panel} aria-labelledby="videochat-me-push">
            <h2 id="videochat-me-push" className={styles.panelTitle}>
              {tp('title')}
            </h2>
            <p className={styles.muted}>{tp('lead')}</p>
            {status.onboarded ? null : (
              <p className={styles.hint}>{t('notifications.afterAccepting')}</p>
            )}
            <PushToggle
              publicKey={push.publicKey}
              pushOn={push.pushOn}
              locale={locale}
              shared={push.shared}
              older={<OlderDevices locale={locale} devices={push.older} />}
            />
          </section>
          <section className={styles.panel} aria-labelledby="videochat-me-peak">
            <h2 id="videochat-me-peak" className={styles.panelTitle}>
              {t('notifications.peakTitle')}
            </h2>
            <ActionForm action={notificationsSectionAction} className={styles.form}>
              <input type="hidden" name="locale" value={locale} />
              <LeaveGuard message={t('leave')} />
              {status.onboarded ? null : (
                <p className={styles.hint}>{t('notifications.afterAccepting')}</p>
              )}
              <FormCheckbox
                name="peakAlerts"
                label={tp('peak')}
                hint={`${tp('peakHint')} ${t('notifications.peakDevices')}`}
                defaultChecked={status.peakAlerts}
              />
              <SubmitButton pendingLabel={t('save.saving')}>{t('save.button')}</SubmitButton>
            </ActionForm>
          </section>
        </>
      ) : (
        <section className={styles.panel}>
          <p>{t('notifications.unavailable')}</p>
        </section>
      )}
    </VideochatMeFrame>
  );
}
