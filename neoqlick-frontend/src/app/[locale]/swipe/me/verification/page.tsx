import { getTranslations } from 'next-intl/server';
import { PhotoUpload } from '@/components/swipe/PhotoUpload';
import styles from '@/components/app/MeSections.module.css';
import swipeStyles from '@/components/swipe/SwipeMe.module.css';
import { accountUrl } from '@/lib/account-links';
import { uploadVerificationAction } from '../../actions';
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
  const { locale, status } = context;
  const profile = status.profile;
  const verification = status.verification;
  const t = await getTranslations({ locale, namespace: 'Swipe' });

  return (
    <SwipeMeFrame locale={locale} section="verification">
      <section className={styles.panel} aria-labelledby="swipe-verification">
        <h2 id="swipe-verification" className={styles.panelTitle}>
          {t('verification.title')}
        </h2>
        <p>{t(`verification.status.${verification.status}`)}</p>
        <p className={styles.muted}>{t('verification.gives')}</p>
        <p className={styles.muted}>{t('verification.shared')}</p>
        {verification.note ? <p className={swipeStyles.ok}>{verification.note}</p> : null}
        {verification.hasPhoto ? (
          // oxlint-disable-next-line nextjs/no-img-element -- private image through the BFF route
          <img
            src={`/${locale}/swipe/img/verification`}
            alt={t('verification.alt')}
            className={styles.preview}
          />
        ) : null}
        {verification.status === 'NONE' || verification.status === 'REJECTED' ? (
          profile.nickname ? (
            <>
              <p className={styles.muted}>
                {t('verification.lead', { nickname: profile.nickname })}
              </p>
              <PhotoUpload
                action={uploadVerificationAction.bind(null, locale)}
                label={t('verification.pick')}
                consentLabel={t('verification.consent')}
                submitLabel={t('verification.send')}
                sentLabel={t('upload.sentToTeam')}
              />
            </>
          ) : (
            <p className={styles.muted}>
              {t.rich('verification.nicknameFirst', {
                link: (chunks) => <a href={accountUrl(locale, '/profile')}>{chunks}</a>,
              })}
            </p>
          )
        ) : null}
      </section>
    </SwipeMeFrame>
  );
}
