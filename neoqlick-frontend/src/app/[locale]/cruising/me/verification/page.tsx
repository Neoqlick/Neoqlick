import { getTranslations } from 'next-intl/server';
import { VerificationPanel } from '@/components/adult/VerificationPanel';
import card from '@/components/cruising/CruisingCard.module.css';
import styles from '@/components/cruising/CruisingProfile.module.css';
import { getAdultVerification } from '@/lib/api/adult';
import { sendVerificationAction, withdrawVerificationAction } from '../../actions';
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
  const verification = await getAdultVerification();

  return (
    <MeFrame
      locale={locale}
      status={status}
      section="verification"
      title={t('sections.verification')}
      lead={t('sectionLeads.verification')}
    >
      <section className={`${card.card} ${card.panel}`} aria-labelledby="me-verification">
        <VerificationPanel
          locale={locale}
          app="CRUISING"
          verification={verification}
          send={sendVerificationAction.bind(null, locale)}
          withdraw={withdrawVerificationAction.bind(null, locale)}
          headingId="me-verification"
          titleClassName={card.title}
          mutedClassName={styles.muted}
        />
      </section>
    </MeFrame>
  );
}
