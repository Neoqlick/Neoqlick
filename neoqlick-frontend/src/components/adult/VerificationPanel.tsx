import { getTranslations } from 'next-intl/server';
import type { AppLocale } from '@/i18n/routing';
import type { AdultApp } from '@/lib/adult';
import type { AdultVerification } from '@/lib/api/adult';
import { VERIFICATION_PHOTO_ROUTE } from '@/lib/verification';
import {
  VerificationActions,
  type VerificationLabels,
  type VerificationResult,
} from './VerificationActions';
import styles from './VerificationPanel.module.css';

type Props = {
  locale: AppLocale;
  app: AdultApp;
  verification: AdultVerification;
  /** The Server Actions of the app, with the locale bound. */
  send: (formData: FormData) => Promise<VerificationResult>;
  withdraw: () => Promise<VerificationResult>;
  headingId: string;
  /** The app's own classes for the heading and the muted lines. */
  titleClassName?: string;
  mutedClassName?: string;
};

/**
 * "Get the Verified badge (optional)": what it is, the state, the person's own photo while it
 * waits (or during the team's 7-day view), and the form. One text and one form for the three apps;
 * only the app the photo is sent from differs.
 */
export async function VerificationPanel({
  locale,
  app,
  verification,
  send,
  withdraw,
  headingId,
  titleClassName,
  mutedClassName,
}: Props) {
  const t = await getTranslations({ locale, namespace: 'Verification' });
  const { status } = verification;
  const canSend = status === 'NONE' || status === 'REJECTED';
  const canWithdraw = status === 'PENDING' || status === 'APPROVED';
  const labels: VerificationLabels = {
    pick: t('pick'),
    consent: t('consent'),
    preview: t('preview'),
    send: status === 'REJECTED' ? t('sendAgain') : t('send'),
    sending: t('sending'),
    sent: t('sent'),
    withdraw: t('withdraw'),
    withdrawConfirm: t('withdrawConfirm'),
    withdrawn: t('withdrawn'),
    notImage: t('errors.notImage'),
    error: t('errors.error'),
  };

  return (
    <div className={styles.stack}>
      <h2 id={headingId} className={titleClassName}>
        {t('title')}
      </h2>
      <p>{t(`status.${status}`)}</p>
      {verification.note && status === 'REJECTED' ? (
        <p className={mutedClassName}>{t('note', { note: verification.note })}</p>
      ) : null}
      {canSend ? (
        <>
          <p className={mutedClassName}>{t('lead')}</p>
          <ul className={styles.steps}>
            <li>{t('step1')}</li>
            <li>{t('step2')}</li>
            <li>{t('step3')}</li>
          </ul>
          <p className={mutedClassName}>{t('privacy')}</p>
        </>
      ) : (
        <p className={mutedClassName}>{t('shared')}</p>
      )}
      {verification.hasPhoto ? (
        <>
          {/* oxlint-disable-next-line nextjs/no-img-element -- private image through the BFF route, never cached */}
          <img
            src={`/${locale}/${VERIFICATION_PHOTO_ROUTE[app]}`}
            alt={t('alt')}
            className={styles.photo}
          />
          {status === 'APPROVED' ? <p className={mutedClassName}>{t('copyOpen')}</p> : null}
        </>
      ) : null}
      <VerificationActions
        canSend={canSend}
        canWithdraw={canWithdraw}
        send={send}
        withdraw={withdraw}
        labels={labels}
      />
    </div>
  );
}
