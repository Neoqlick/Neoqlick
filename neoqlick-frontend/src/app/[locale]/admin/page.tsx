import { getTranslations } from 'next-intl/server';
import styles from '@/components/app/app.module.css';
import { AdminLoadError } from '@/components/app/AdminLoadError';
import { PageHeader } from '@/components/app/PageHeader';
import { loadAdmin } from '@/lib/admin-load';
import { Stat, StatGrid } from '@/components/ui/Stat';
import { resolveLocale } from '@/i18n/locale';
import { getAdminCruisingOverview } from '@/lib/api/cruising';
import { getAdminSwipeOverview } from '@/lib/api/swipe';
import { getVideochatStats } from '@/lib/api/videochat';
import { listAdultVerifications, listReviewSuspensions } from '@/lib/api/adult';

type PageProps = { params: Promise<{ locale: string }> };

/** What waits for a moderator across the three apps: reports, takedowns, verifications, appeals. */
export default async function AdminHomePage({ params }: PageProps) {
  const locale = resolveLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Admin.home' });
  // One failing section must not hide the others: its numbers show "–" (unknown, never 0) and a
  // notice says so. A 401 goes to the sign-in page.
  const loaded = await Promise.all([
    loadAdmin(locale, getAdminCruisingOverview()),
    loadAdmin(locale, getAdminSwipeOverview()),
    loadAdmin(locale, getVideochatStats()),
    loadAdmin(locale, listAdultVerifications()),
    loadAdmin(locale, listReviewSuspensions()),
  ]);
  const [cruising, swipe, videochat, verifications, reviews] = [
    loaded[0].ok ? loaded[0].data : null,
    loaded[1].ok ? loaded[1].data : null,
    loaded[2].ok ? loaded[2].data : null,
    loaded[3].ok ? loaded[3].data : null,
    loaded[4].ok ? loaded[4].data : null,
  ] as const;

  return (
    <div className={styles.stack}>
      <PageHeader title={t('title')} lead={t('lead')} />
      {loaded.some((item) => !item.ok) ? <AdminLoadError href="/admin" /> : null}

      <section aria-labelledby="home-shared">
        <h2 id="home-shared" className={styles.panelTitle}>
          {t('shared')}
        </h2>
        <StatGrid label={t('shared')}>
          <Stat
            label={t('verifications')}
            value={verifications?.length ?? '–'}
            href="/admin/swipe?tab=queue"
          />
          <Stat
            label={t('suspensionReviews')}
            value={reviews?.length ?? '–'}
            href="/admin/videochat"
          />
        </StatGrid>
      </section>

      <section aria-labelledby="home-cruising">
        <h2 id="home-cruising" className={styles.panelTitle}>
          {t('cruising')}
        </h2>
        <StatGrid label={t('cruising')}>
          <Stat
            label={t('pendingSpots')}
            value={cruising?.pendingSpots ?? '–'}
            href="/admin/cruising"
          />
          <Stat
            label={t('openReports')}
            value={cruising?.openReports ?? '–'}
            href="/admin/cruising?tab=reports"
          />
          <Stat
            label={t('openTakedowns')}
            value={cruising?.openTakedowns ?? '–'}
            href="/admin/cruising?tab=takedowns"
          />
          <Stat label={t('suspended')} value={cruising?.suspended ?? '–'} href="/admin/cruising" />
        </StatGrid>
      </section>

      <section aria-labelledby="home-swipe">
        <h2 id="home-swipe" className={styles.panelTitle}>
          {t('swipe')}
        </h2>
        <StatGrid label={t('swipe')}>
          <Stat
            label={t('openReports')}
            value={swipe?.openReports ?? '–'}
            href="/admin/swipe?tab=reports"
          />
          <Stat
            label={t('openTakedowns')}
            value={swipe?.openTakedowns ?? '–'}
            href="/admin/swipe?tab=takedowns"
          />
          <Stat
            label={t('suspended')}
            value={swipe?.suspended ?? '–'}
            href="/admin/swipe?tab=suspended"
          />
        </StatGrid>
      </section>

      <section aria-labelledby="home-videochat">
        <h2 id="home-videochat" className={styles.panelTitle}>
          {t('videochat')}
        </h2>
        <StatGrid label={t('videochat')}>
          <Stat label={t('online')} value={videochat?.online ?? '–'} href="/admin/videochat" />
          <Stat label={t('waiting')} value={videochat?.waiting ?? '–'} href="/admin/videochat" />
        </StatGrid>
      </section>
    </div>
  );
}
