import { getTranslations } from 'next-intl/server';
import { PhotoUpload } from '@/components/swipe/PhotoUpload';
import styles from '@/components/app/MeSections.module.css';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import { accountUrl } from '@/lib/account-links';
import { uploadVerificationAction } from '../../me-actions';
import { loadVideochatMe, VideochatMeFrame, videochatMeMetadata } from '../shell';

type PageProps = { params: Promise<{ locale: string }> };

export const generateMetadata = ({ params }: PageProps) =>
  videochatMeMetadata(params, 'verification');

/** The optional Verified badge: its state, and the photo that asks for it. */
export default async function VideochatMeVerificationPage({ params }: PageProps) {
  const { locale, user, status } = await loadVideochatMe(params, 'verification');
  const verification = status.verification;
  const name = user.username ?? status.profile.nickname;
  const t = await getTranslations({ locale, namespace: 'Videochat' });
  const tu = await getTranslations({ locale, namespace: 'Swipe.upload' });

  return (
    <VideochatMeFrame locale={locale} section="verification" accepted={status.onboarded}>
      <section className={styles.panel} aria-labelledby="videochat-verification">
        <h2 id="videochat-verification" className={styles.panelTitle}>
          {t('verification.title')}
          {verification.status === 'APPROVED' ? <VerifiedBadge label={t('verified')} /> : null}
        </h2>
        <p>{t(`verification.status.${verification.status}`)}</p>
        <p className={styles.muted}>{t('verification.shared')}</p>
        {verification.note && verification.status === 'REJECTED' ? (
          <p className={styles.muted}>{verification.note}</p>
        ) : null}
        {verification.status === 'PENDING' ? (
          // oxlint-disable-next-line nextjs/no-img-element -- private image through the BFF route
          <img
            src={`/${locale}/videochat/verification-photo`}
            alt={t('verification.alt')}
            className={styles.preview}
          />
        ) : null}
        {verification.status === 'NONE' || verification.status === 'REJECTED' ? (
          name ? (
            <>
              <p className={styles.muted}>{t('verification.lead', { nickname: name })}</p>
              <PhotoUpload
                action={uploadVerificationAction.bind(null, locale)}
                label={t('verification.pick')}
                consentLabel={t('verification.consent')}
                submitLabel={t('verification.send')}
                sentLabel={tu('sentToTeam')}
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
    </VideochatMeFrame>
  );
}
