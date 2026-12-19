import { VerificationPanel } from '@/components/adult/VerificationPanel';
import styles from '@/components/app/MeSections.module.css';
import { getAdultVerification } from '@/lib/api/adult';
import { sendVerificationAction, withdrawVerificationAction } from '../../me-actions';
import { loadVideochatMe, VideochatMeFrame, videochatMeMetadata } from '../shell';

type PageProps = { params: Promise<{ locale: string }> };

export const generateMetadata = ({ params }: PageProps) =>
  videochatMeMetadata(params, 'verification');

/** The optional Verified badge: its state, and the photo that asks for it. */
export default async function VideochatMeVerificationPage({ params }: PageProps) {
  const { locale, status } = await loadVideochatMe(params, 'verification');
  const verification = await getAdultVerification();

  return (
    <VideochatMeFrame locale={locale} section="verification" accepted={status.onboarded}>
      <section className={styles.panel} aria-labelledby="videochat-verification">
        <VerificationPanel
          locale={locale}
          app="VIDEOCHAT"
          verification={verification}
          send={sendVerificationAction.bind(null, locale)}
          withdraw={withdrawVerificationAction.bind(null, locale)}
          headingId="videochat-verification"
          titleClassName={styles.panelTitle}
          mutedClassName={styles.muted}
        />
      </section>
    </VideochatMeFrame>
  );
}
