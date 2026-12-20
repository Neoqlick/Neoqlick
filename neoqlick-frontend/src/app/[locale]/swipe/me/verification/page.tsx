import { VerificationPanel } from '@/components/adult/VerificationPanel';
import styles from '@/components/app/MeSections.module.css';
import { getAdultVerification } from '@/lib/api/adult';
import { sendVerificationAction, withdrawVerificationAction } from '../../actions';
import { loadSwipeMe, SwipeMeFrame, swipeMeMetadata } from '../shell';

export const generateMetadata = ({ params }: { params: Promise<{ locale: string }> }) =>
  swipeMeMetadata(params, 'verification');

/** The optional Verified badge: its state, and the photo that asks for it. */
export default async function SwipeMeVerificationPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const context = await loadSwipeMe(params, 'verification');
  if (!context.ok) return context.gate;
  const { locale } = context;
  const verification = await getAdultVerification();

  return (
    <SwipeMeFrame locale={locale} section="verification">
      <section className={styles.panel} aria-labelledby="swipe-verification">
        <VerificationPanel
          locale={locale}
          app="SWIPE"
          verification={verification}
          send={sendVerificationAction.bind(null, locale)}
          withdraw={withdrawVerificationAction.bind(null, locale)}
          headingId="swipe-verification"
          titleClassName={styles.panelTitle}
          mutedClassName={styles.muted}
        />
      </section>
    </SwipeMeFrame>
  );
}
