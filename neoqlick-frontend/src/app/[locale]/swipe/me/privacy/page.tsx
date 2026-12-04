import { getTranslations } from 'next-intl/server';
import { ActionForm, FormCheckbox } from '@/components/app/ActionForm';
import { LeaveGuard } from '@/components/app/LeaveGuard';
import styles from '@/components/app/MeSections.module.css';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { Link } from '@/i18n/navigation';
import { privacySectionAction } from '../../actions';
import { loadSwipeMe, SwipeMeFrame, swipeMeMetadata } from '../shell';

export const generateMetadata = ({ params }: { params: Promise<{ locale: string }> }) =>
  swipeMeMetadata(params, 'privacy');

/** Privacy: whether photos start blurred, and where the private album is. */
export default async function SwipeMePrivacyPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const context = await loadSwipeMe(params, 'privacy');
  if (!context.ok) return context.gate;
  const { locale, status } = context;
  const t = await getTranslations({ locale, namespace: 'Swipe.me' });

  return (
    <SwipeMeFrame locale={locale} section="privacy">
      <section className={styles.panel} aria-labelledby="swipe-me-privacy">
        <h2 id="swipe-me-privacy" className={styles.panelTitle}>
          {t('privacy.title')}
        </h2>
        <ActionForm action={privacySectionAction} className={styles.form}>
          <input type="hidden" name="locale" value={locale} />
          <LeaveGuard message={t('leave')} />
          <FormCheckbox
            name="blurPhotos"
            label={t('privacy.blurPhotos')}
            hint={t('privacy.blurPhotosHint')}
            defaultChecked={status.profile.blurPhotos}
          />
          {/* Save to archive (6.2.1.20): on unless the API says it is off. The marker tells the action
              that this page carried the switch: a page loaded before this one has no switch, and its
              form must never turn the archive off by leaving it out. */}
          <input type="hidden" name="keepArchiveShown" value="1" />
          <FormCheckbox
            name="keepArchive"
            label={t('privacy.keepArchive')}
            hint={t('privacy.keepArchiveHint')}
            defaultChecked={status.profile.keepArchive ?? true}
          />
          <SubmitButton pendingLabel={t('save.saving')}>{t('save.button')}</SubmitButton>
        </ActionForm>
      </section>
      <section className={styles.panel} aria-labelledby="swipe-me-album-privacy">
        <h2 id="swipe-me-album-privacy" className={styles.panelTitle}>
          {t('privacy.albumTitle')}
        </h2>
        <p className={styles.muted}>{t('privacy.albumBody')}</p>
        <p>
          <Link href="/swipe/me?tab=album">{t('privacy.albumLink')} →</Link>
        </p>
      </section>
    </SwipeMeFrame>
  );
}
