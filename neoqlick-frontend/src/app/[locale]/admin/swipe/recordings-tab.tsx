import { getTranslations } from 'next-intl/server';
import { AdminLoadError } from '@/components/app/AdminLoadError';
import { ActionForm } from '@/components/app/ActionForm';
import styles from '@/components/app/app.module.css';
import { EmptyState } from '@/components/ui/EmptyState';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { SiteLocale } from '@/i18n/routing';
import { listAdminLiveRecordings } from '@/lib/api/swipe-recordings';
import { loadAdmin } from '@/lib/admin-load';
import { formatDateTime } from '@/lib/format';
import { recordingLength } from '@/lib/live-recording';
import { recordingModAction } from './actions';
import swipe from './swipe-admin.module.css';

/**
 * The recordings of Lives that the team holds (a report, an order): opened one at a time, each
 * opening logged by the API before the first byte, released or deleted. Nothing else of the
 * host's archive is shown here.
 */
export async function AdminRecordingsTab({ locale }: { locale: SiteLocale }) {
  const t = await getTranslations({ locale, namespace: 'AdminSwipe' });
  const nothing = (await getTranslations({ locale, namespace: 'Admin' }))('nothingHere');
  const tr = await getTranslations({ locale, namespace: 'AdminSwipe.recordings' });
  const loaded = await loadAdmin(locale, listAdminLiveRecordings());
  const items = loaded.ok ? loaded.data : [];

  return (
    <section className={styles.panel}>
      <h2 className={styles.panelTitle}>{t('tabs.recordings')}</h2>
      <p className={styles.muted}>{tr('lead')}</p>
      {!loaded.ok ? <AdminLoadError href="/admin/swipe?tab=recordings" /> : null}
      {loaded.ok && items.length === 0 ? (
        <EmptyState compact headingLevel={3} title={nothing} body={tr('empty')} />
      ) : null}
      {items.map((item) => (
        <article key={item.id} className={swipe.item}>
          <div className={swipe.body}>
            <p className={styles.prewrap}>{item.title || t('noTitle')}</p>
            <p className={styles.muted}>
              <code>{item.status}</code>
              {item.heldAt ? ` · ${tr('heldSince')}: ${formatDateTime(item.heldAt, locale)}` : ''}
              {item.endedAt ? ` · ${tr('ended')}: ${formatDateTime(item.endedAt, locale)}` : ''}
              {item.durationS !== null ? ` · ${recordingLength(item.durationS)}` : ''}
              {item.deleted ? ` · ${tr('deleted')}` : ''}
            </p>
            {item.status !== 'READY' ? null : (
              <p>
                <a
                  href={`/${locale}/admin/swipe/img/recording/${item.id}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {tr('open')}
                </a>
              </p>
            )}
            <ActionForm
              action={recordingModAction.bind(null, locale, item.id)}
              className={styles.form}
            >
              <div className={styles.actions}>
                <SubmitButton
                  size="sm"
                  variant="secondary"
                  name="decision"
                  value="release"
                  confirm={t('confirm.releaseRecording')}
                >
                  {tr('release')}
                </SubmitButton>
                <SubmitButton
                  size="sm"
                  name="decision"
                  value="delete"
                  confirm={t('confirm.deleteRecording')}
                >
                  {tr('delete')}
                </SubmitButton>
              </div>
            </ActionForm>
          </div>
        </article>
      ))}
    </section>
  );
}
