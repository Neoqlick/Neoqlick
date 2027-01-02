import { getTranslations } from 'next-intl/server';
import { ActionForm, FormCheckbox } from '@/components/app/ActionForm';
import { LeaveGuard } from '@/components/app/LeaveGuard';
import styles from '@/components/app/MeSections.module.css';
import { HiddenWords } from '@/components/swipe/HiddenWords';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { Link } from '@/i18n/navigation';
import { isNotFound } from '@/lib/api/errors';
import { listHiddenWords, type HiddenWordsPage } from '@/lib/api/swipe';
import { privacySectionAction } from '../../actions';
import { loadSwipeMe, SwipeMeFrame, swipeMeMetadata } from '../shell';

export const generateMetadata = ({ params }: { params: Promise<{ locale: string }> }) =>
  swipeMeMetadata(params, 'privacy');

/**
 * My first page of hidden words: the page itself when read, `null` when the API has no such route
 * (an API older than this page: the section is not shown) and `'error'` when it cannot be read.
 */
async function readHiddenWords(): Promise<HiddenWordsPage | null | 'error'> {
  try {
    return await listHiddenWords();
  } catch (error) {
    return isNotFound(error) ? null : 'error';
  }
}

/** Privacy: whether photos start blurred, where the private album is, and the hidden words of my Lives. */
export default async function SwipeMePrivacyPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const context = await loadSwipeMe(params, 'privacy');
  if (!context.ok) return context.gate;
  const { locale, status } = context;
  const t = await getTranslations({ locale, namespace: 'Swipe.me' });
  const tc = await getTranslations({ locale, namespace: 'Calls' });
  const hidden = await readHiddenWords();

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
          {/* Save to archive: on unless the API says it is off. The marker tells the action
              that this page carried the switch: a page loaded before this one has no switch, and its
              form must never turn the archive off by leaving it out. */}
          <input type="hidden" name="keepArchiveShown" value="1" />
          <FormCheckbox
            name="keepArchive"
            label={t('privacy.keepArchive')}
            hint={t('privacy.keepArchiveHint')}
            defaultChecked={status.profile.keepArchive ?? true}
          />
          {/* Video calls from a match: on unless the API says it is off (same marker as above). */}
          <input type="hidden" name="callsOnShown" value="1" />
          <FormCheckbox
            name="callsOn"
            label={tc('settings.callsOn')}
            hint={tc('settings.hint')}
            defaultChecked={status.profile.callsOn ?? true}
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
      {hidden === null ? null : (
        <section className={styles.panel} aria-labelledby="swipe-me-hidden-words">
          <h2 id="swipe-me-hidden-words" className={styles.panelTitle}>
            {t('hiddenWords.title')}
          </h2>
          {/* The section keeps its words if a later read of this page fails. */}
          <HiddenWords locale={locale} initial={hidden === 'error' ? null : hidden} />
        </section>
      )}
    </SwipeMeFrame>
  );
}
