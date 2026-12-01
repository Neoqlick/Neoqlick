import { getTranslations } from 'next-intl/server';
import { ActionForm } from '@/components/app/ActionForm';
import { AdultBlocksList } from '@/components/adult/AdultBlocksList';
import styles from '@/components/app/MeSections.module.css';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { listAdultBlocks } from '@/lib/api/adult';
import { formatDateTime } from '@/lib/format';
import { unblockAction } from '../../actions';
import { loadSwipeMe, SwipeMeFrame, swipeMeMetadata } from '../shell';

export const generateMetadata = ({ params }: { params: Promise<{ locale: string }> }) =>
  swipeMeMetadata(params, 'blocked');

/** The people I blocked, in the three 18+ apps. */
export default async function SwipeMeBlockedPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const context = await loadSwipeMe(params, 'blocked');
  if (!context.ok) return context.gate;
  const { locale } = context;
  const tb = await getTranslations({ locale, namespace: 'Swipe.blocks' });
  const tm = await getTranslations({ locale, namespace: 'Swipe.me' });
  const blocks = await listAdultBlocks('SWIPE').catch(() => null);

  return (
    <SwipeMeFrame locale={locale} section="blocked">
      <section className={styles.panel} aria-labelledby="swipe-blocks">
        <h2 id="swipe-blocks" className={styles.panelTitle}>
          {tb('title')}
        </h2>
        {blocks === null ? (
          <p role="alert">{tm('blocked.loadError')}</p>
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
    </SwipeMeFrame>
  );
}
