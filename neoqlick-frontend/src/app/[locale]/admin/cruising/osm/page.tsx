import { getTranslations } from 'next-intl/server';
import { ActionForm, FormCheckbox, FormInput, FormSelect } from '@/components/app/ActionForm';
import { AdminLoadError } from '@/components/app/AdminLoadError';
import styles from '@/components/app/app.module.css';
import { PageHeader } from '@/components/app/PageHeader';
import { Badge } from '@/components/ui/Badge';
import { Checkbox } from '@/components/ui/Field';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar } from '@/components/ui/FilterBar';
import { Pagination } from '@/components/ui/Pagination';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { Tabs } from '@/components/ui/Tabs';
import { buttonClassName } from '@/components/ui/buttonStyles';
import { Link } from '@/i18n/navigation';
import { resolveLocale } from '@/i18n/locale';
import type { AppLocale } from '@/i18n/routing';
import { listOsmRuns, listOsmVenues, type OsmRun, type OsmVenue } from '@/lib/api/cruising-osm';
import { loadAdmin } from '@/lib/admin-load';
import { countryName } from '@/lib/cruising';
import { firstParam, formatDateTime } from '@/lib/format';
import {
  activeFlags,
  countryRows,
  OSM_BULK_MAX,
  OSM_COUNTRIES,
  parseQueueFilter,
  QUEUE_CHANGES,
  QUEUE_KINDS,
  QUEUE_STATES,
  queueQuery,
  type QueueFilter,
} from '@/lib/osm-admin';
import { bulkAction, startRunAction } from './actions';
import { SelectionCount } from './SelectionCount';
import admin from '../cruising-admin.module.css';

type PageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const VIEWS = ['queue', 'runs'] as const;
type View = (typeof VIEWS)[number];

type T = Awaited<ReturnType<typeof getTranslations<'AdminCruisingOsm'>>>;

function runTone(status: OsmRun['status']) {
  if (status === 'DONE') return 'success' as const;
  if (status === 'FAILED') return 'danger' as const;
  if (status === 'UNCHANGED') return 'neutral' as const;
  return 'warning' as const;
}

/** Admin → Cruising → OpenStreetMap: the import's runs and the queue of venues it brought. */
export default async function AdminCruisingOsmPage({ params, searchParams }: PageProps) {
  const locale = resolveLocale((await params).locale);
  const query = Object.fromEntries(
    Object.entries(await searchParams).map(([key, value]) => [key, firstParam(value)]),
  );
  const view: View = VIEWS.find((value) => value === query.view) ?? 'queue';
  const t = await getTranslations({ locale, namespace: 'AdminCruisingOsm' });

  return (
    <div className={styles.stack}>
      <PageHeader
        title={t('title')}
        lead={t('lead')}
        back={{ href: '/admin/cruising', label: t('back') }}
      />
      <Tabs
        variant="segmented"
        label={t('title')}
        items={VIEWS.map((value) => ({
          href: `/admin/cruising/osm?view=${value}`,
          label: t(`views.${value}`),
          current: value === view,
        }))}
      />
      {view === 'runs' ? (
        <RunsView locale={locale} t={t} />
      ) : (
        <QueueView locale={locale} t={t} filter={parseQueueFilter(query)} />
      )}
    </div>
  );
}

// ---- Runs --------------------------------------------------------------------------------------

async function RunsView({ locale, t }: { locale: AppLocale; t: T }) {
  const loaded = await loadAdmin(locale, listOsmRuns(1, 100));
  if (!loaded.ok) return <AdminLoadError href="/admin/cruising/osm?view=runs" />;
  const runs = loaded.data.items;
  // Server Component: rendered once per request.
  // oxlint-disable-next-line react/purity
  const rows = countryRows(runs, new Date());
  const countries = OSM_COUNTRIES.map((code) => ({
    value: code,
    label: `${countryName(code, locale)} (${code})`,
  })).toSorted((a, b) => a.label.localeCompare(b.label, locale));

  return (
    <>
      <section className={styles.panel} aria-labelledby="osm-start">
        <h2 id="osm-start" className={styles.panelTitle}>
          {t('runs.startTitle')}
        </h2>
        <p className={styles.muted}>{t('runs.startLead')}</p>
        <ActionForm action={startRunAction.bind(null, locale)} className={styles.form}>
          <FormSelect
            id="osm-country"
            name="countryCode"
            label={t('runs.country')}
            placeholder={t('runs.chooseCountry')}
            options={countries}
            defaultValue=""
            required
          />
          <FormCheckbox
            id="osm-dry"
            name="dryRun"
            label={t('runs.dryRun')}
            hint={t('runs.dryRunHint')}
            defaultChecked
          />
          <FormCheckbox
            id="osm-force"
            name="force"
            label={t('runs.force')}
            hint={t('runs.forceHint')}
          />
          <FormCheckbox
            id="osm-shrink"
            name="acceptShrink"
            label={t('runs.acceptShrink')}
            hint={t('runs.acceptShrinkHint')}
          />
          <div>
            <SubmitButton pendingLabel={t('runs.starting')}>{t('runs.start')}</SubmitButton>
          </div>
        </ActionForm>
      </section>

      <section className={styles.panel} aria-labelledby="osm-countries">
        <h2 id="osm-countries" className={styles.panelTitle}>
          {t('countries.title')}
        </h2>
        <p className={styles.muted}>{t('countries.lead')}</p>
        <div className={styles.tableWrap}>
          <table className={`${styles.table} ${styles.tableCompact}`}>
            <caption className="visually-hidden">{t('countries.title')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('countries.country')}</th>
                <th scope="col">{t('countries.lastReal')}</th>
                <th scope="col">{t('countries.result')}</th>
                <th scope="col">{t('countries.nextReal')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const counts = row.lastReal?.summary?.counts;
                return (
                  <tr key={row.code}>
                    <th scope="row">{countryName(row.code, locale)}</th>
                    <td>
                      {row.lastReal ? formatDateTime(row.lastReal.finishedAt, locale) : t('never')}
                    </td>
                    <td>
                      {counts
                        ? t('countries.counts', {
                            created: counts.created,
                            duplicates: counts.duplicates,
                            flagged: counts.flagged,
                          })
                        : '—'}
                    </td>
                    <td>
                      {row.waitUntil
                        ? t('countries.waitUntil', {
                            date: formatDateTime(row.waitUntil.toISOString(), locale),
                          })
                        : t('countries.now')}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className={styles.panel} aria-labelledby="osm-runs">
        <h2 id="osm-runs" className={styles.panelTitle}>
          {t('runs.listTitle', { count: loaded.data.total })}
        </h2>
        {runs.length === 0 ? (
          <EmptyState
            compact
            headingLevel={3}
            title={t('runs.emptyTitle')}
            body={t('runs.empty')}
          />
        ) : (
          <div className={styles.tableWrap}>
            <table className={`${styles.table} ${styles.tableCompact}`}>
              <caption className="visually-hidden">
                {t('runs.listTitle', { count: runs.length })}
              </caption>
              <thead>
                <tr>
                  <th scope="col">{t('runs.country')}</th>
                  <th scope="col">{t('runs.kind')}</th>
                  <th scope="col">{t('runs.status')}</th>
                  <th scope="col">{t('runs.queuedAt')}</th>
                  <th scope="col">{t('runs.counts')}</th>
                  <th scope="col">
                    <span className="visually-hidden">{t('runs.details')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {runs.map((run) => (
                  <tr key={run.id}>
                    <th scope="row">{countryName(run.countryCode, locale)}</th>
                    <td>{run.dryRun ? t('runs.dry') : t('runs.real')}</td>
                    <td>
                      <Badge tone={runTone(run.status)}>{t(`runs.statuses.${run.status}`)}</Badge>
                      {run.error ? (
                        <span className={styles.sub}>
                          {t(`runs.errors.${run.error as 'INTERNAL'}`)}
                        </span>
                      ) : null}
                    </td>
                    <td>{formatDateTime(run.queuedAt, locale)}</td>
                    <td>
                      {run.summary?.counts
                        ? t('countries.counts', {
                            created: run.summary.counts.created,
                            duplicates: run.summary.counts.duplicates,
                            flagged: run.summary.counts.flagged,
                          })
                        : '—'}
                    </td>
                    <td>
                      <Link
                        href={`/admin/cruising/osm/runs/${run.id}`}
                        className={buttonClassName({ variant: 'secondary', size: 'sm' })}
                      >
                        {t('runs.details')}
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

// ---- The queue -------------------------------------------------------------------------------------

function flagTone(flag: ReturnType<typeof activeFlags>[number]) {
  return flag === 'nearSchool' || flag === 'needsCity' ? ('danger' as const) : ('warning' as const);
}

type TypesT = Awaited<ReturnType<typeof getTranslations<'Cruising.types'>>>;

function Row({ venue, t, tt, locale }: { venue: OsmVenue; t: T; tt: TypesT; locale: AppLocale }) {
  const name =
    venue.spot?.name ?? venue.duplicateOf?.name ?? String(venue.tags.name ?? venue.osmId);
  const city = venue.spot?.city || String(venue.tags._city ?? venue.tags['addr:city'] ?? '');
  const kind = venue.spot?.type ?? null;
  const flags = activeFlags(venue.flags);
  const status = venue.spot?.status ?? null;
  return (
    <tr>
      <td>
        <Checkbox id={`pick-${venue.id}`} name="ids" value={venue.id} label={name} />
      </td>
      <td>{kind ? tt(kind) : '—'}</td>
      <td>{city || '—'}</td>
      <td>
        <ul className={admin.flags}>
          {flags.length === 0 ? <li>—</li> : null}
          {flags.map((flag) => (
            <li key={flag}>
              <Badge tone={flagTone(flag)}>
                {t(`flags.${flag}`, { count: venue.flags.nearOthers })}
              </Badge>
            </li>
          ))}
        </ul>
      </td>
      <td>
        <span>{t(`states.${venue.state}`)}</span>
        {status ? <span className={styles.sub}>{t(`spotStatus.${status}`)}</span> : null}
        {venue.change !== 'NONE' ? (
          <span className={styles.sub}>{t(`changes.${venue.change}`)}</span>
        ) : null}
      </td>
      <td>
        <Link
          href={`/admin/cruising/osm/venues/${venue.id}`}
          className={buttonClassName({ variant: 'secondary', size: 'sm' })}
        >
          {t('queue.open')}
          <span className="visually-hidden"> {name}</span>
        </Link>
        <span className="visually-hidden">{formatDateTime(venue.lastSeenAt, locale)}</span>
      </td>
    </tr>
  );
}

async function QueueView({ locale, t, filter }: { locale: AppLocale; t: T; filter: QueueFilter }) {
  const loaded = await loadAdmin(locale, listOsmVenues(filter));
  const tt = await getTranslations({ locale, namespace: 'Cruising.types' });
  const countries = OSM_COUNTRIES.map((code) => ({
    value: code,
    label: `${countryName(code, locale)} (${code})`,
  })).toSorted((a, b) => a.label.localeCompare(b.label, locale));
  const filtered = Object.keys(queueQuery({ ...filter, page: 1 })).length > 0;
  const base = queueQuery({ ...filter, page: 1 });

  return (
    <>
      <section className={styles.panel} aria-labelledby="osm-filter">
        <h2 id="osm-filter" className={styles.panelTitle}>
          {t('queue.title')}
        </h2>
        <p className={styles.muted}>{t('queue.lead', { max: OSM_BULK_MAX })}</p>
        <FilterBar
          label={t('queue.filters')}
          actions={<SubmitButton variant="secondary">{t('queue.filter')}</SubmitButton>}
        >
          <input type="hidden" name="view" value="queue" />
          <FormSelect
            id="f-country"
            name="country"
            label={t('queue.country')}
            placeholder={t('queue.any')}
            options={countries}
            defaultValue={filter.country ?? ''}
          />
          <FormSelect
            id="f-state"
            name="state"
            label={t('queue.state')}
            placeholder={t('queue.any')}
            options={QUEUE_STATES.map((value) => ({ value, label: t(`states.${value}`) }))}
            defaultValue={filter.state ?? ''}
          />
          <FormSelect
            id="f-change"
            name="change"
            label={t('queue.change')}
            placeholder={t('queue.any')}
            options={QUEUE_CHANGES.map((value) => ({ value, label: t(`changes.${value}`) }))}
            defaultValue={filter.change ?? ''}
          />
          <FormSelect
            id="f-kind"
            name="kind"
            label={t('queue.kind')}
            placeholder={t('queue.any')}
            options={QUEUE_KINDS.map((value) => ({ value, label: t(`kinds.${value}`) }))}
            defaultValue={filter.kind ?? ''}
          />
          <FormCheckbox
            id="f-needs-city"
            name="needsCity"
            value="true"
            label={t('queue.needsCity')}
            defaultChecked={filter.needsCity === true}
          />
        </FilterBar>
      </section>

      {!loaded.ok ? (
        <AdminLoadError
          href={`/admin/cruising/osm?${new URLSearchParams({ view: 'queue', ...base })}`}
        />
      ) : loaded.data.items.length === 0 ? (
        <EmptyState
          title={filtered ? t('queue.noMatchTitle') : t('queue.emptyTitle')}
          body={filtered ? t('queue.noMatch') : t('queue.empty')}
        />
      ) : (
        <ActionForm action={bulkAction.bind(null, locale)} className={styles.panel}>
          <h3 className={styles.panelTitle}>{t('queue.count', { count: loaded.data.total })}</h3>
          <div className={styles.tableWrap}>
            <table className={`${styles.table} ${styles.tableCompact}`}>
              <caption className="visually-hidden">{t('queue.title')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('queue.venue')}</th>
                  <th scope="col">{t('queue.kind')}</th>
                  <th scope="col">{t('queue.city')}</th>
                  <th scope="col">{t('queue.flagsTitle')}</th>
                  <th scope="col">{t('queue.stateTitle')}</th>
                  <th scope="col">
                    <span className="visually-hidden">{t('queue.open')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {loaded.data.items.map((venue) => (
                  <Row key={venue.id} venue={venue} t={t} tt={tt} locale={locale} />
                ))}
              </tbody>
            </table>
          </div>
          <SelectionCount
            max={OSM_BULK_MAX}
            template={t.raw('queue.selected') as string}
            overTemplate={t.raw('queue.selectedOver') as string}
          />
          <FormInput
            id="bulk-reason"
            name="reason"
            label={t('bulk.reason')}
            hint={t('bulk.reasonHint')}
            maxLength={500}
          />
          <div className={styles.actions}>
            <SubmitButton size="sm" variant="publish" name="action" value="approve">
              {t('bulk.approve')}
            </SubmitButton>
            <SubmitButton size="sm" variant="secondary" name="action" value="reject">
              {t('bulk.reject')}
            </SubmitButton>
            <SubmitButton size="sm" variant="secondary" name="action" value="keep">
              {t('bulk.keep')}
            </SubmitButton>
          </div>
          <p className={styles.muted}>{t('bulk.note', { max: OSM_BULK_MAX })}</p>
        </ActionForm>
      )}
      {loaded.ok ? (
        <Pagination
          page={loaded.data.page}
          totalPages={loaded.data.totalPages}
          pathname="/admin/cruising/osm"
          query={{ view: 'queue', ...queueQuery({ ...filter, page: 1 }) }}
        />
      ) : null}
    </>
  );
}
