import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { AdminLoadError } from '@/components/app/AdminLoadError';
import styles from '@/components/app/app.module.css';
import { PageHeader } from '@/components/app/PageHeader';
import { Badge } from '@/components/ui/Badge';
import { resolveLocale } from '@/i18n/locale';
import { getOsmRun, type OsmRun, type OsmRunCounts } from '@/lib/api/cruising-osm';
import { isNotFound } from '@/lib/api/errors';
import { loadAdmin } from '@/lib/admin-load';
import { countryName } from '@/lib/cruising';
import { formatDateTime } from '@/lib/format';
import { isUuid, readCandidate } from '@/lib/osm-admin';

type PageProps = { params: Promise<{ locale: string; id: string }> };

const COUNTS: (keyof OsmRunCounts)[] = [
  'read',
  'kept',
  'created',
  'duplicates',
  'updated',
  'flagged',
  'skippedKind',
  'skippedPrivate',
  'skippedName',
  'skippedRemoved',
  'skippedHours',
];

/** Admin → Cruising → OpenStreetMap → one run: what it did, its counts and, for a dry run, its first candidates. */
export default async function AdminOsmRunPage({ params }: PageProps) {
  const { locale: rawLocale, id } = await params;
  const locale = resolveLocale(rawLocale);
  // An address that is not an id is no run or venue: no call to the API.
  if (!isUuid(id)) notFound();
  const t = await getTranslations({ locale, namespace: 'AdminCruisingOsm' });
  const tt = await getTranslations({ locale, namespace: 'Cruising.types' });
  const loaded = await loadAdmin(
    locale,
    getOsmRun(id).catch((error: unknown) => {
      if (isNotFound(error)) return null;
      throw error;
    }),
  );
  if (!loaded.ok) return <AdminLoadError href={`/admin/cruising/osm/runs/${id}`} />;
  const run: OsmRun | null = loaded.data;
  if (!run) notFound();
  const summary = run.summary;
  const candidates = (summary?.candidates ?? []).flatMap((value) => readCandidate(value) ?? []);

  return (
    <div className={styles.stack}>
      <PageHeader
        title={t('run.title', { country: countryName(run.countryCode, locale) })}
        lead={run.dryRun ? t('run.dryLead') : t('run.realLead')}
        back={{ href: '/admin/cruising/osm?view=runs', label: t('run.back') }}
        meta={<Badge>{t(`runs.statuses.${run.status}`)}</Badge>}
      />
      {run.error ? (
        <div className={styles.panel} role="note">
          <strong>{t('run.failed')}</strong> {t(`runs.errors.${run.error as 'INTERNAL'}`)}
        </div>
      ) : null}
      <section className={styles.panel} aria-labelledby="run-facts">
        <h2 id="run-facts" className={styles.panelTitle}>
          {t('run.facts')}
        </h2>
        <dl className={styles.facts}>
          <dt>{t('runs.kind')}</dt>
          <dd>{run.dryRun ? t('runs.dry') : t('runs.real')}</dd>
          <dt>{t('runs.queued')}</dt>
          <dd>{formatDateTime(run.queuedAt, locale)}</dd>
          <dt>{t('run.started')}</dt>
          <dd>{formatDateTime(run.startedAt, locale)}</dd>
          <dt>{t('run.finished')}</dt>
          <dd>{formatDateTime(run.finishedAt, locale)}</dd>
          <dt>{t('run.extractAt')}</dt>
          <dd>{formatDateTime(run.extractAt, locale)}</dd>
          <dt>{t('run.options')}</dt>
          <dd>
            {[
              summary?.options?.force ? t('runs.force') : null,
              summary?.options?.acceptShrink || summary?.acceptedShrink
                ? t('runs.acceptShrink')
                : null,
            ]
              .filter(Boolean)
              .join(' · ') || '—'}
          </dd>
        </dl>
      </section>

      {summary?.counts ? (
        <section className={styles.panel} aria-labelledby="run-counts">
          <h2 id="run-counts" className={styles.panelTitle}>
            {t('run.counts')}
          </h2>
          <div className={styles.tableWrap}>
            <table className={`${styles.table} ${styles.tableCompact}`}>
              <caption className="visually-hidden">{t('run.counts')}</caption>
              <tbody>
                {COUNTS.map((key) => (
                  <tr key={key}>
                    <th scope="row">{t(`run.count.${key}`)}</th>
                    <td>{summary.counts?.[key] ?? 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {run.dryRun && run.status === 'DONE' ? (
        <section className={styles.panel} aria-labelledby="run-candidates">
          <h2 id="run-candidates" className={styles.panelTitle}>
            {t('run.candidates', { count: candidates.length })}
          </h2>
          <p className={styles.muted}>{t('run.candidatesLead')}</p>
          {candidates.length === 0 ? (
            <p className={styles.muted}>{t('run.noCandidates')}</p>
          ) : (
            <div className={styles.tableWrap}>
              <table className={`${styles.table} ${styles.tableCompact}`}>
                <caption className="visually-hidden">
                  {t('run.candidates', { count: candidates.length })}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">{t('queue.venue')}</th>
                    <th scope="col">{t('queue.kind')}</th>
                    <th scope="col">{t('queue.city')}</th>
                    <th scope="col">{t('run.outcome')}</th>
                  </tr>
                </thead>
                <tbody>
                  {candidates.map((candidate, index) => (
                    <tr key={`${candidate.name}-${index}`}>
                      <th scope="row">{candidate.name}</th>
                      <td>{tt(candidate.kind as 'SAUNA')}</td>
                      <td>{candidate.city ?? t('run.noCity')}</td>
                      <td>
                        {candidate.outcome === 'create'
                          ? t('run.willCreate')
                          : t('run.duplicateOf', { meters: candidate.distanceToDuplicate ?? 0 })}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}
