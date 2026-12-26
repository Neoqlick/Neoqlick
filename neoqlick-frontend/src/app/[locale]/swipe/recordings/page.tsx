import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MeShell } from '@/components/app/MeShell';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { resolveCruisingLocale } from '@/i18n/locale';
import { getSwipeStatus } from '@/lib/api/swipe';
import { listLiveRecordings, type RecordingsPage } from '@/lib/api/swipe-recordings';
import { requireUser } from '@/lib/auth/session';
import { firstParam, formatDateTime } from '@/lib/format';
import { daysLeft, recordingLength } from '@/lib/live-recording';
import { SwipeGate } from '../Gate';
import styles from '@/components/swipe/Recordings.module.css';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Swipe.recordings' });
  // Private to the host: behind the account and never indexed.
  return { title: t('title'), robots: { index: false, follow: false } };
}

/**
 * The host's recorded Lives: private, each with its date, title, length and the days left, or
 * "Preparing your recording". One button on each ready row opens it. Nobody else sees this page.
 */
export default async function SwipeRecordingsPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const locale = resolveCruisingLocale((await params).locale);
  await requireUser(locale, `/${locale}/swipe/recordings`);
  const status = await getSwipeStatus();
  const gate = await SwipeGate({ locale, status });
  if (gate) return gate;

  const after = firstParam((await searchParams).after);
  const t = await getTranslations({ locale, namespace: 'Swipe.recordings' });
  let page: RecordingsPage | null = null;
  try {
    page = await listLiveRecordings(after && /^[0-9a-f-]{36}$/i.test(after) ? after : undefined);
  } catch {
    page = null;
  }
  const now = Date.now();

  return (
    <MeShell title={t('title')} lead={t('lead')}>
      {page === null ? (
        <p role="alert">{t('loadError')}</p>
      ) : page.items.length === 0 ? (
        <EmptyState title={t('empty')} />
      ) : (
        <>
          <ul className={styles.list}>
            {page.items.map((item) => {
              const left = item.ready ? daysLeft(item.expiresAt, now) : null;
              return (
                <li key={item.id} className={styles.row}>
                  <div className={styles.text}>
                    <p className={styles.title}>{item.title || t('untitled')}</p>
                    <p className={styles.meta}>
                      {formatDateTime(item.startedAt, locale)}
                      {item.ready && item.durationS !== null
                        ? ` · ${recordingLength(item.durationS)}`
                        : ''}
                      {!item.ready
                        ? ` · ${t('preparing')}`
                        : left !== null
                          ? ` · ${t('daysLeft', { count: left })}`
                          : ''}
                    </p>
                  </div>
                  {item.ready ? (
                    <Button
                      href={`/swipe/recordings/${item.id}`}
                      prefetch={false}
                      variant="secondary"
                      size="sm"
                    >
                      {t('open')}
                    </Button>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {page.next ? (
            <div className={styles.more}>
              <Button
                href={`/swipe/recordings?after=${page.next}`}
                prefetch={false}
                variant="secondary"
              >
                {t('more')}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </MeShell>
  );
}
