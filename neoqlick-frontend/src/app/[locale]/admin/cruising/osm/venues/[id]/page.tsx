import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import {
  ActionForm,
  FormCheckboxGroup,
  FormInput,
  FormSelect,
  FormTextarea,
} from '@/components/app/ActionForm';
import { AdminLoadError } from '@/components/app/AdminLoadError';
import styles from '@/components/app/app.module.css';
import { PageHeader } from '@/components/app/PageHeader';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Checkbox } from '@/components/ui/Field';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { Link } from '@/i18n/navigation';
import { resolveLocale } from '@/i18n/locale';
import { getOsmVenue, type OsmVenueDetail } from '@/lib/api/cruising-osm';
import { isNotFound } from '@/lib/api/errors';
import { loadAdmin } from '@/lib/admin-load';
import { countryName, LIMITS, osmLink, SPOT_TAGS, SPOT_TYPES, TAGS_FIELD } from '@/lib/cruising';
import { formatDateTime } from '@/lib/format';
import { activeFlags, incomingDiff, incomingMove, isUuid, shownJson } from '@/lib/osm-admin';
import { changeAction, editSpotAction, resolveAction, spotDecisionAction } from '../../actions';
import admin from '../../../cruising-admin.module.css';

type PageProps = { params: Promise<{ locale: string; id: string }> };

/** Admin → Cruising → OpenStreetMap → one venue: its data, what changed in OpenStreetMap, and the team's decisions. */
export default async function AdminOsmVenuePage({ params }: PageProps) {
  const { locale: rawLocale, id } = await params;
  const locale = resolveLocale(rawLocale);
  // An address that is not an id is no run or venue: no call to the API.
  if (!isUuid(id)) notFound();
  const t = await getTranslations({ locale, namespace: 'AdminCruisingOsm' });
  const tt = await getTranslations({ locale, namespace: 'Cruising.types' });
  const tg = await getTranslations({ locale, namespace: 'Cruising.tags' });
  const ts = await getTranslations({ locale, namespace: 'Cruising.spotForm' });
  const loaded = await loadAdmin(
    locale,
    getOsmVenue(id).catch((error: unknown) => {
      if (isNotFound(error)) return null;
      throw error;
    }),
  );
  if (!loaded.ok) return <AdminLoadError href={`/admin/cruising/osm/venues/${id}`} />;
  const venue: OsmVenueDetail | null = loaded.data;
  if (!venue) notFound();

  const { spot } = venue;
  const name = spot?.name ?? venue.duplicateOf?.name ?? String(venue.tags.name ?? venue.osmId);
  const flags = activeFlags(venue.flags);
  const diff = incomingDiff({
    spot,
    website: venue.website,
    incomingTags: venue.incomingTags,
    incomingLat: venue.incomingLat,
    incomingLng: venue.incomingLng,
  });
  const moved = incomingMove({
    spot,
    incomingLat: venue.incomingLat,
    incomingLng: venue.incomingLng,
  });
  const usedTags = Object.entries(venue.tags).filter(([key]) => !key.startsWith('_'));
  const pending = spot?.status === 'PENDING';

  return (
    <div className={styles.stack}>
      <PageHeader
        title={name}
        lead={t('venue.lead')}
        back={{ href: '/admin/cruising/osm?view=queue', label: t('venue.back') }}
        meta={
          <>
            {flags.map((flag) => (
              <Badge
                key={flag}
                tone={flag === 'nearSchool' || flag === 'needsCity' ? 'danger' : 'warning'}
              >
                {t(`flags.${flag}`, { count: venue.flags.nearOthers })}
              </Badge>
            ))}
          </>
        }
      />

      {venue.flags.nearSchool ? <Alert tone="warning">{t('venue.nearSchoolNote')}</Alert> : null}
      {venue.flags.needsCity ? <Alert tone="warning">{t('venue.needsCityNote')}</Alert> : null}

      <section className={styles.panel} aria-labelledby="venue-facts">
        <h2 id="venue-facts" className={styles.panelTitle}>
          {t('venue.facts')}
        </h2>
        <dl className={styles.facts}>
          <dt>{t('venue.element')}</dt>
          <dd>
            <a href={venue.osmUrl} target="_blank" rel="noopener noreferrer">
              {t('venue.elementLink', {
                type: t(`venue.types.${venue.osmType}`),
                id: venue.osmId,
              })}
            </a>{' '}
            · {t('venue.version', { version: venue.osmVersion })} ·{' '}
            {t('venue.edited', { date: formatDateTime(venue.osmEditedAt, locale) })}
          </dd>
          <dt>{t('queue.country')}</dt>
          <dd>{countryName(venue.countryCode, locale)}</dd>
          <dt>{t('queue.stateTitle')}</dt>
          <dd>
            {t(`states.${venue.state}`)}
            {venue.state === 'LINKED' ? ` · ${t(`origins.${venue.origin}`)}` : ''}
            {venue.change !== 'NONE' ? ` · ${t(`changes.${venue.change}`)}` : ''}
          </dd>
          {spot ? (
            <>
              <dt>{t('venue.spot')}</dt>
              <dd>
                <Badge tone={spot.status === 'LIVE' ? 'success' : 'warning'}>
                  {t(`spotStatus.${spot.status}`)}
                </Badge>{' '}
                {tt(spot.type)} · {spot.city || t('venue.noCity')}
              </dd>
              <dt>{t('venue.position')}</dt>
              <dd>
                {spot.lat.toFixed(5)}, {spot.lng.toFixed(5)} ·{' '}
                <a href={osmLink(spot.lat, spot.lng)} target="_blank" rel="noopener noreferrer">
                  {t('venue.onMap')}
                </a>
              </dd>
              <dt>{t('venue.hours')}</dt>
              <dd>{spot.openingHours ?? '—'}</dd>
              <dt>{t('venue.description')}</dt>
              <dd className={styles.prewrap}>{spot.description || t('venue.noDescription')}</dd>
            </>
          ) : (
            <>
              <dt>{t('venue.position')}</dt>
              <dd>
                {venue.lat.toFixed(5)}, {venue.lng.toFixed(5)} ·{' '}
                <a href={osmLink(venue.lat, venue.lng)} target="_blank" rel="noopener noreferrer">
                  {t('venue.onMap')}
                </a>
              </dd>
            </>
          )}
          <dt>{t('venue.website')}</dt>
          <dd>
            {venue.websiteHidden
              ? t('venue.websiteHidden')
              : venue.website
                ? (() => {
                    try {
                      return new URL(venue.website).hostname;
                    } catch {
                      return t('venue.websiteInvalid');
                    }
                  })()
                : '—'}
          </dd>
          <dt>{t('venue.tags')}</dt>
          <dd>
            {usedTags.length === 0
              ? '—'
              : usedTags.map(([key, value]) => `${key}=${String(value)}`).join(' · ')}
          </dd>
        </dl>
      </section>

      {venue.state === 'DUPLICATE' && venue.duplicateOf ? (
        <section className={styles.panel} aria-labelledby="venue-duplicate">
          <h2 id="venue-duplicate" className={styles.panelTitle}>
            {t('venue.duplicateTitle')}
          </h2>
          <p>
            {t('venue.duplicateOf', {
              name: venue.duplicateOf.name,
              type: tt(venue.duplicateOf.type),
              status: t(`spotStatus.${venue.duplicateOf.status}`),
              meters: venue.duplicateOf.distanceMeters ?? 0,
            })}
          </p>
          {venue.nearbySpots.length > 1 ? (
            <ul>
              {venue.nearbySpots.map((near) => (
                <li key={near.id}>
                  {t('venue.nearby', {
                    name: near.name,
                    type: tt(near.type),
                    meters: near.distanceMeters,
                  })}
                </li>
              ))}
            </ul>
          ) : null}
          <ActionForm action={resolveAction.bind(null, locale, venue.id)} className={styles.form}>
            <p className={styles.muted}>{t('venue.resolveHint')}</p>
            <div className={styles.actions}>
              <SubmitButton size="sm" name="decision" value="merge">
                {t('venue.merge')}
              </SubmitButton>
              <SubmitButton size="sm" variant="secondary" name="decision" value="create">
                {t('venue.create')}
              </SubmitButton>
              <SubmitButton size="sm" variant="secondary" name="decision" value="skip">
                {t('venue.skip')}
              </SubmitButton>
            </div>
          </ActionForm>
        </section>
      ) : null}

      {venue.change !== 'NONE' ? (
        <section className={styles.panel} aria-labelledby="venue-change">
          <h2 id="venue-change" className={styles.panelTitle}>
            {t('venue.changeTitle')}
          </h2>
          <p className={styles.muted}>{t(`venue.changeLead.${venue.change}`)}</p>
          <ActionForm action={changeAction.bind(null, locale, venue.id)} className={styles.form}>
            {diff.length > 0 ? (
              <div className={styles.tableWrap}>
                <table className={`${styles.table} ${styles.tableCompact}`}>
                  <caption className="visually-hidden">{t('venue.changeTitle')}</caption>
                  <thead>
                    <tr>
                      <th scope="col">{t('venue.field')}</th>
                      <th scope="col">{t('venue.current')}</th>
                      <th scope="col">{t('venue.incoming')}</th>
                      <th scope="col">{t('venue.take')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {diff.map((row) => (
                      <tr key={row.field}>
                        <th scope="row">{t(`venue.fields.${row.field}`)}</th>
                        <td className={admin.diffCurrent}>{row.current ?? '—'}</td>
                        <td className={row.differs ? admin.diffNow : admin.diffCurrent}>
                          {row.incoming ?? '—'}
                          {row.field === 'position' && moved !== null && row.differs ? (
                            <span className={styles.sub}>
                              {t('venue.moved', { meters: moved })}
                            </span>
                          ) : null}
                        </td>
                        <td>
                          {row.differs ? (
                            <Checkbox
                              id={`take-${row.field}`}
                              name="fields"
                              value={row.field}
                              label={t('venue.takeField', {
                                field: t(`venue.fields.${row.field}`),
                              })}
                            />
                          ) : (
                            t('venue.same')
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
            <div className={styles.actions}>
              {diff.length > 0 ? (
                <SubmitButton size="sm" name="decision" value="apply">
                  {t('venue.apply')}
                </SubmitButton>
              ) : null}
              <SubmitButton size="sm" variant="secondary" name="decision" value="keep">
                {t('venue.keep')}
              </SubmitButton>
            </div>
            <p className={styles.muted}>{t('venue.keepHint')}</p>
          </ActionForm>
        </section>
      ) : null}

      {spot ? (
        <section className={styles.panel} aria-labelledby="venue-decide">
          <h2 id="venue-decide" className={styles.panelTitle}>
            {t('venue.decideTitle')}
          </h2>
          {pending ? (
            <ActionForm
              action={spotDecisionAction.bind(null, locale, spot.id)}
              className={styles.form}
            >
              <FormInput
                id="venue-reason"
                name="reason"
                label={t('bulk.reason')}
                hint={t('venue.reasonHint')}
                maxLength={LIMITS.rejectReason}
              />
              <div className={styles.actions}>
                <SubmitButton
                  size="sm"
                  variant="publish"
                  name="decision"
                  value="approve"
                  disabled={venue.flags.needsCity}
                >
                  {t('venue.publish')}
                </SubmitButton>
                <SubmitButton size="sm" variant="secondary" name="decision" value="reject">
                  {t('venue.reject')}
                </SubmitButton>
              </div>
              {venue.flags.needsCity ? (
                <p className={styles.muted}>{t('venue.publishBlocked')}</p>
              ) : null}
            </ActionForm>
          ) : (
            <p className={styles.muted}>
              {t('venue.notPending', { status: t(`spotStatus.${spot.status}`) })}
            </p>
          )}

          <details className={admin.edit}>
            <summary>{t('venue.edit')}</summary>
            <ActionForm action={editSpotAction.bind(null, locale, spot.id)} className={styles.form}>
              <FormInput
                id="edit-name"
                name="name"
                label={ts('name')}
                maxLength={LIMITS.name}
                defaultValue={spot.name}
              />
              <FormSelect
                id="edit-type"
                name="type"
                label={ts('type')}
                options={SPOT_TYPES.map((value) => ({ value, label: tt(value) }))}
                defaultValue={spot.type}
              />
              <FormInput
                id="edit-lat"
                name="lat"
                label={ts('lat')}
                inputMode="decimal"
                defaultValue={String(spot.lat)}
              />
              <FormInput
                id="edit-lng"
                name="lng"
                label={ts('lng')}
                inputMode="decimal"
                defaultValue={String(spot.lng)}
              />
              <FormInput
                id="edit-city"
                name="city"
                label={ts('city')}
                maxLength={LIMITS.city}
                defaultValue={spot.city}
              />
              <FormTextarea
                id="edit-description"
                name="description"
                label={ts('description')}
                hint={t('venue.descriptionHint')}
                rows={5}
                maxLength={LIMITS.description}
                defaultValue={spot.description}
              />
              <input type="hidden" name={TAGS_FIELD} value="1" />
              <input
                type="hidden"
                name="shown"
                value={shownJson({
                  name: spot.name,
                  type: spot.type,
                  lat: String(spot.lat),
                  lng: String(spot.lng),
                  city: spot.city,
                  description: spot.description,
                  openingHours: spot.openingHours ?? '',
                  tags: spot.tags.join('\n'),
                })}
              />
              <FormCheckboxGroup
                name="tags"
                idPrefix="edit-tags"
                legend={ts('tags')}
                options={SPOT_TAGS.map((value) => ({ value, label: tg(value) }))}
                defaultValues={spot.tags}
              />
              <FormInput
                id="edit-hours"
                name="openingHours"
                label={ts('openingHours')}
                hint={ts('openingHoursHint')}
                maxLength={LIMITS.openingHours}
                defaultValue={spot.openingHours ?? ''}
              />
              <SubmitButton size="sm" variant="secondary">
                {t('venue.save')}
              </SubmitButton>
            </ActionForm>
          </details>

          {venue.website && !venue.websiteHidden ? (
            <ActionForm action={editSpotAction.bind(null, locale, spot.id)}>
              <input type="hidden" name="hideWebsite" value="1" />
              <p className={styles.muted}>{t('venue.hideWebsiteHint')}</p>
              <SubmitButton size="sm" variant="secondary" confirm={t('venue.hideWebsiteConfirm')}>
                {t('venue.hideWebsite')}
              </SubmitButton>
            </ActionForm>
          ) : null}
          {spot.status === 'LIVE' ? (
            <p>
              <Link href={`/cruising/spots/${spot.slug}`}>{t('venue.publicPage')}</Link>
            </p>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
