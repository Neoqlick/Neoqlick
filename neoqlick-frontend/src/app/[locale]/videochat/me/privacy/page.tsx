import { getTranslations } from 'next-intl/server';
import { ActionForm, FormCheckbox } from '@/components/app/ActionForm';
import { LeaveGuard } from '@/components/app/LeaveGuard';
import { MeShell } from '@/components/app/MeShell';
import styles from '@/components/swipe/SwipeMe.module.css';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { Button } from '@/components/ui/Button';
import { accountUrl } from '@/lib/account-links';
import { privacySectionAction } from '../../me-actions';
import { readVideochatMe, VideochatMeFrame, videochatMeMetadata } from '../shell';

type PageProps = { params: Promise<{ locale: string }> };

export const generateMetadata = ({ params }: PageProps) => videochatMeMetadata(params, 'privacy');

/**
 * Privacy: whether the people I talk to see my username, and what that means. The entry page and
 * the rules link here, so someone who has not entered yet reads what they will find.
 */
export default async function VideochatMePrivacyPage({ params }: PageProps) {
  const { locale, user, status } = await readVideochatMe(params, 'privacy');
  const t = await getTranslations({ locale, namespace: 'Videochat.me' });

  if (!status.profile) {
    return (
      <MeShell title={t('sections.privacy.title')} lead={t('sections.privacy.lead')}>
        <section className={styles.panel} aria-labelledby="videochat-me-privacy">
          <h2 id="videochat-me-privacy" className={styles.panelTitle}>
            {t('privacy.title')}
          </h2>
          <p>{t('privacy.beforeEntering')}</p>
          <div className={styles.actions}>
            <Button href="/videochat/room">{t('privacy.enter')}</Button>
          </div>
        </section>
      </MeShell>
    );
  }

  return (
    <VideochatMeFrame locale={locale} section="privacy">
      <section className={styles.panel} aria-labelledby="videochat-me-privacy">
        <h2 id="videochat-me-privacy" className={styles.panelTitle}>
          {t('privacy.title')}
        </h2>
        <ActionForm action={privacySectionAction} className={styles.form}>
          <input type="hidden" name="locale" value={locale} />
          <LeaveGuard message={t('leave')} />
          <FormCheckbox
            className={styles.check}
            name="showName"
            label={t('privacy.showName')}
            hint={
              user.username
                ? t('privacy.showNameHint', { username: user.username })
                : t.rich('privacy.noUsername', {
                    link: (chunks) => <a href={accountUrl(locale, '/profile')}>{chunks}</a>,
                  })
            }
            defaultChecked={status.profile.nickname !== null}
          />
          <p className={styles.hint}>{t('privacy.openCall')}</p>
          <SubmitButton pendingLabel={t('save.saving')}>{t('save.button')}</SubmitButton>
        </ActionForm>
      </section>
    </VideochatMeFrame>
  );
}
