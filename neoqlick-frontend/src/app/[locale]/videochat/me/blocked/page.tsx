import { getTranslations } from 'next-intl/server';
import { AdultBlocksList } from '@/components/adult/AdultBlocksList';
import { ActionForm } from '@/components/app/ActionForm';
import styles from '@/components/app/MeSections.module.css';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { listAdultBlocks } from '@/lib/api/adult';
import { formatDateTime } from '@/lib/format';
import { unblockAction } from '../../me-actions';
import { loadVideochatMe, VideochatMeFrame, videochatMeMetadata } from '../shell';

type PageProps = { params: Promise<{ locale: string }> };

export const generateMetadata = ({ params }: PageProps) => videochatMeMetadata(params, 'blocked');

/** The people I blocked, in the three 18+ apps. */
export default async function VideochatMeBlockedPage({ params }: PageProps) {
  const { locale, status } = await loadVideochatMe(params, 'blocked');
  const tb = await getTranslations({ locale, namespace: 'Videochat.blocks' });
  const t = await getTranslations({ locale, namespace: 'Videochat.me' });
  const blocks = await listAdultBlocks('VIDEOCHAT').catch(() => null);

  return (
    <VideochatMeFrame locale={locale} section="blocked" accepted={status.onboarded}>
      <section className={styles.panel} aria-labelledby="videochat-blocks">
        <h2 id="videochat-blocks" className={styles.panelTitle}>
          {tb('title')}
        </h2>
        {blocks === null ? (
          <p role="alert">{t('blocked.loadError')}</p>
        ) : blocks.length === 0 ? (
          <p className={styles.muted}>{tb('empty')}</p>
        ) : (
          <>
            <p className={styles.muted}>{tb('lead')}</p>
            <AdultBlocksList
              blocks={blocks}
              otherApp={tb('otherApp')}
              blockedOn={(date) => tb('blockedOn', { date })}
              blockedIn={(app, date) => tb('blockedOnIn', { app, date })}
              date={(iso) => formatDateTime(iso, locale)}
              action={(block) => (
                <ActionForm action={unblockAction.bind(null, locale, block.ref)}>
                  <SubmitButton variant="ghost" size="sm" pendingLabel={tb('unblocking')}>
                    {tb('unblock')}
                  </SubmitButton>
                </ActionForm>
              )}
            />
          </>
        )}
      </section>
    </VideochatMeFrame>
  );
}
