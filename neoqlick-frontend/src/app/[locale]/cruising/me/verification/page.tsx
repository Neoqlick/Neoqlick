import { getTranslations } from 'next-intl/server';
import card from '@/components/cruising/CruisingCard.module.css';
import styles from '@/components/cruising/CruisingProfile.module.css';
import { VerificationUpload } from '@/components/cruising/VerificationUpload';
import { VerifiedBadge } from '@/components/cruising/VerifiedBadge';
import { Alert } from '@/components/ui/Alert';
import { uploadVerificationAction } from '../../actions';
import { loadMe, MeFrame, meMetadata } from '../shell';

export const generateMetadata = ({ params }: { params: Promise<{ locale: string }> }) =>
  meMetadata(params, 'verification');

/** The verification badge: what it takes, where it stands, and the upload that asks for it. */
export default async function CruisingMeVerificationPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const context = await loadMe(params, 'verification');
  if (!context.ok) return context.gate;
  const { locale, status } = context;
  const t = await getTranslations({ locale, namespace: 'Cruising.me' });
  const tv = await getTranslations({ locale, namespace: 'Cruising.verification' });
  const tb = await getTranslations({ locale, namespace: 'Cruising.verified' });
  const verification = status.verification;

  return (
    <MeFrame
      locale={locale}
      status={status}
      section="verification"
      title={t('sections.verification')}
      lead={t('sectionLeads.verification')}
    >
      <section className={`${card.card} ${card.panel}`} aria-labelledby="me-verification">
        <h2 id="me-verification" className={card.title}>
          {tv('title')}
        </h2>
        {status.verified ? (
          <>
            <p>
              <VerifiedBadge label={tb('label')} help={tb('help')} />
            </p>
            <p className={styles.muted}>{tv('approved')}</p>
          </>
        ) : verification.status === 'PENDING' ? (
          <Alert tone="info">{tv('pending')}</Alert>
        ) : (
          <>
            {verification.status === 'REJECTED' ? (
              <Alert tone="warning">
                {tv('rejected')}
                {verification.note ? ` ${tv('rejectedNote', { note: verification.note })}` : ''}
              </Alert>
            ) : null}
            <p className={styles.muted}>{tv('lead')}</p>
            <ul className={styles.chips}>
              <li className={styles.chip}>{tv('step1')}</li>
              <li className={styles.chip}>{tv('step2')}</li>
              <li className={styles.chip}>{tv('step3')}</li>
            </ul>
            <p className={styles.muted}>{tv('privacy')}</p>
            <VerificationUpload
              action={uploadVerificationAction.bind(null, locale)}
              submitLabel={verification.status === 'REJECTED' ? tv('sendAgain') : tv('send')}
            />
          </>
        )}
      </section>
    </MeFrame>
  );
}
