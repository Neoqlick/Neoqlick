import { getTranslations } from 'next-intl/server';
import { EmptyState } from '@/components/ui/EmptyState';
import { AdminLoadError } from '@/components/app/AdminLoadError';
import {
  ActionForm,
  FormCheckbox,
  FormInput,
  FormSelect,
  FormTextarea,
} from '@/components/app/ActionForm';
import styles from '@/components/app/app.module.css';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { Tabs } from '@/components/ui/Tabs';
import { isApiError } from '@/lib/api/errors';
import { Link } from '@/i18n/navigation';
import type { SiteLocale } from '@/i18n/routing';
import {
  listAdminAppeals,
  listAdminFlashes,
  listAdminHeldCases,
  listAdminLiveSchedules,
  listAdminLives,
  listAdminNow,
  listAdminNowCities,
  listAdminSocialStats,
  type AdminLiveItem,
  type AdminSocialHealth,
} from '@/lib/api/swipe-social';
import { loadAdmin } from '@/lib/admin-load';
import { PLACE_COUNTRIES } from '@/lib/countries';
import { formatDateTime } from '@/lib/format';
import {
  addNowCityAction,
  appealDecisionAction,
  flashModAction,
  heldCaseAction,
  liveModAction,
  liveScheduleRemoveAction,
  nowModAction,
} from './actions';
import { HighlightMarks, StickerMarks } from './parts';
import swipe from './swipe-admin.module.css';

export function AdminSocialHealthBanner({
  health,
  title,
  summary,
}: {
  health: AdminSocialHealth | null;
  title: string;
  summary: string;
}) {
  if (!health) return null;
  const hasAlert =
    health.overdueFiles > 0 ||
    health.overdueHiddenFlashes > 0 ||
    health.openAppeals > 0 ||
    health.openHeldCases > 0;
  return (
    <div className={styles.panel} role={hasAlert ? 'alert' : 'note'}>
      <strong>{title}:</strong> {summary}
    </div>
  );
}

export async function AdminFlashesTab({
  locale,
  bucket,
}: {
  locale: SiteLocale;
  bucket: 'new' | 'hidden' | 'held';
}) {
  const t = await getTranslations({ locale, namespace: 'AdminSwipe' });
  const nothing = (await getTranslations({ locale, namespace: 'Admin' }))('nothingHere');
  const ts = await getTranslations({ locale, namespace: 'AdminSwipe.flashes' });
  const loaded = await loadAdmin(locale, listAdminFlashes(bucket));
  const items = loaded.ok ? loaded.data : [];

  return (
    <section className={styles.panel}>
      <h2 className={styles.panelTitle}>{t('tabs.flashes')}</h2>
      <Tabs
        variant="segmented"
        label={t('tabs.flashes')}
        items={(['hidden', 'held', 'new'] as const).map((status) => ({
          href: `/admin/swipe?tab=flashes&bucket=${status}`,
          label: ts(`buckets.${status}`),
          current: bucket === status,
        }))}
      />
      {!loaded.ok ? <AdminLoadError href={`/admin/swipe?tab=flashes&bucket=${bucket}`} /> : null}
      {loaded.ok && items.length === 0 ? (
        <EmptyState compact headingLevel={3} title={nothing} body={ts('empty')} />
      ) : null}
      {items.map((flash) => (
        <article key={flash.id} className={swipe.item}>
          <div className={swipe.body}>
            <p>
              <strong>
                <code>{flash.ref}</code>
              </strong>{' '}
              · {flash.status}
              {flash.hiddenCause ? ` (${flash.hiddenCause})` : ''} · {flash.viewMode} ·{' '}
              {flash.audience}
              {flash.overdue ? ` · ⚠ ${ts('overdue')}` : ''}
            </p>
            <p className={styles.muted}>
              <Link href={`/admin/adult/users/${flash.owner.id}`}>
                <strong>{flash.owner.nickname ?? flash.owner.name}</strong>
              </Link>{' '}
              · {flash.owner.email} · {formatDateTime(flash.createdAt, locale)}
              {flash.targetAt
                ? ` · ${ts('target')}: ${formatDateTime(flash.targetAt, locale)}`
                : ''}
              {flash.daysLeft !== null ? ` · ${ts('daysLeft', { days: flash.daysLeft })}` : ''}
              {flash.preserve ? ` · ${ts('preserved')}` : ''}
            </p>
            <HighlightMarks locale={locale} highlights={flash.highlights} />
            <StickerMarks stickers={flash.stickers} place={flash.place} altText={flash.altText} />
            {flash.hasFile ? (
              <p>
                <a
                  href={`/${locale}/admin/swipe/img/flash/${flash.id}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {ts('openFile')}
                </a>
              </p>
            ) : null}
            <ActionForm
              action={flashModAction.bind(null, locale, flash.id)}
              className={styles.form}
            >
              <FormInput name="reason" label={ts('removeReason')} maxLength={300} />
              <FormCheckbox
                name="blockImage"
                label={ts('blockImage')}
                defaultChecked={flash.status === 'HIDDEN' || flash.status === 'HELD'}
              />
              <FormInput
                name="note"
                label={ts('preserveNote')}
                defaultValue={flash.preserveNote ?? ''}
                maxLength={1000}
              />
              <div className={styles.actions}>
                {flash.status === 'LIVE' ? (
                  <>
                    <SubmitButton size="sm" variant="secondary" name="decision" value="reviewed">
                      {ts('reviewed')}
                    </SubmitButton>
                    <SubmitButton size="sm" variant="secondary" name="decision" value="hide">
                      {t('hide')}
                    </SubmitButton>
                  </>
                ) : null}
                {flash.status === 'HIDDEN' ? (
                  <SubmitButton size="sm" variant="secondary" name="decision" value="restore">
                    {ts('restore')}
                  </SubmitButton>
                ) : null}
                {flash.status === 'HELD' ? (
                  <SubmitButton size="sm" variant="secondary" name="decision" value="release">
                    {ts('release')}
                  </SubmitButton>
                ) : null}
                {flash.status !== 'REMOVED' && flash.status !== 'EXPIRED' ? (
                  <SubmitButton
                    size="sm"
                    name="decision"
                    value="remove"
                    confirm={t('confirm.removeFlash')}
                  >
                    {t('removeForGood')}
                  </SubmitButton>
                ) : null}
                <SubmitButton
                  size="sm"
                  variant="secondary"
                  name="decision"
                  value={flash.preserve ? 'preserveOff' : 'preserveOn'}
                >
                  {flash.preserve ? ts('unpreserve') : ts('preserve')}
                </SubmitButton>
              </div>
            </ActionForm>
          </div>
        </article>
      ))}
    </section>
  );
}

export async function AdminAppealsTab({ locale }: { locale: SiteLocale }) {
  const t = await getTranslations({ locale, namespace: 'AdminSwipe' });
  const nothing = (await getTranslations({ locale, namespace: 'Admin' }))('nothingHere');
  const ta = await getTranslations({ locale, namespace: 'AdminSwipe.appeals' });
  const tk = await getTranslations({ locale, namespace: 'Swipe.notices.kinds' });
  const tn = await getTranslations({ locale, namespace: 'Swipe.notices' });
  const loaded = await loadAdmin(locale, listAdminAppeals('OPEN'));
  const items = loaded.ok ? loaded.data : [];

  return (
    <section className={styles.panel}>
      <h2 className={styles.panelTitle}>{t('tabs.appeals')}</h2>
      {!loaded.ok ? <AdminLoadError href="/admin/swipe?tab=appeals" /> : null}
      {loaded.ok && items.length === 0 ? (
        <EmptyState compact headingLevel={3} title={nothing} body={ta('empty')} />
      ) : null}
      {items.map((appeal) => (
        <article key={appeal.id} className={swipe.item}>
          <div className={swipe.body}>
            <p>
              <strong>{tk(appeal.notice.kind)}</strong>
              {appeal.notice.flashRef ? (
                <>
                  {' '}
                  · <code>{appeal.notice.flashRef}</code>
                </>
              ) : null}{' '}
              · {formatDateTime(appeal.createdAt, locale)}
            </p>
            <p className={styles.muted}>
              <Link href={`/admin/adult/users/${appeal.user.id}`}>
                <strong>{appeal.user.nickname ?? appeal.user.name}</strong>
              </Link>{' '}
              · {appeal.user.email}
            </p>
            <p className={styles.muted}>
              <strong>{tn('factsLabel')}:</strong> {appeal.notice.facts}
              {appeal.notice.reason ? ` · ${tn('reasonLabel')}: ${appeal.notice.reason}` : ''}
            </p>
            <p className={styles.prewrap}>{appeal.message}</p>
            <ActionForm
              action={appealDecisionAction.bind(null, locale, appeal.id)}
              className={styles.form}
            >
              <FormTextarea
                name="answer"
                label={ta('answerLabel')}
                rows={3}
                maxLength={2000}
                required
              />
              <div className={styles.actions}>
                <SubmitButton size="sm" name="decision" value="accept">
                  {ta('accept')}
                </SubmitButton>
                <SubmitButton size="sm" variant="secondary" name="decision" value="reject">
                  {ta('reject')}
                </SubmitButton>
              </div>
            </ActionForm>
          </div>
        </article>
      ))}
    </section>
  );
}

export async function AdminHeldCasesTab({ locale }: { locale: SiteLocale }) {
  const t = await getTranslations({ locale, namespace: 'AdminSwipe' });
  const nothing = (await getTranslations({ locale, namespace: 'Admin' }))('nothingHere');
  const th = await getTranslations({ locale, namespace: 'AdminSwipe.heldCases' });
  const loaded = await loadAdmin(locale, listAdminHeldCases());
  const items = loaded.ok ? loaded.data : [];

  return (
    <section className={styles.panel}>
      <h2 className={styles.panelTitle}>{t('tabs.heldCases')}</h2>
      <p className={styles.muted}>{th('lead')}</p>
      {!loaded.ok ? <AdminLoadError href="/admin/swipe?tab=heldCases" /> : null}
      {loaded.ok && items.length === 0 ? (
        <EmptyState compact headingLevel={3} title={nothing} body={th('empty')} />
      ) : null}
      {items.map((item) => (
        <article key={item.id} className={swipe.item}>
          <div className={swipe.body}>
            <p>
              <strong>{item.category}</strong> · {item.kind}
              {item.flashRef ? (
                <>
                  {' '}
                  · <code>{item.flashRef}</code>
                </>
              ) : null}{' '}
              · {formatDateTime(item.openedAt, locale)}
            </p>
            <p className={styles.muted}>
              {item.authorNickname ?? '—'}
              {item.decidedAt
                ? ` · ${item.decision} (${formatDateTime(item.decidedAt, locale)})`
                : ''}
              {item.fileKeepUntil
                ? ` · ${th('keepUntil')}: ${formatDateTime(item.fileKeepUntil, locale)}`
                : ''}
              {item.preserve ? ` · ${th('preserved')}` : ''}
            </p>
            <StickerMarks stickers={item.stickers} mentions={false} />
            {item.hasFile ? (
              <p>
                <a
                  href={`/${locale}/admin/swipe/img/held/${item.id}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {th('openFile')}
                </a>
              </p>
            ) : null}
            <ActionForm action={heldCaseAction.bind(null, locale, item.id)} className={styles.form}>
              {!item.decidedAt ? (
                <FormCheckbox
                  name="blockImage"
                  label={th('blockImage')}
                  defaultChecked={item.category === 'MINOR' || item.category === 'NON_CONSENSUAL'}
                />
              ) : null}
              <FormInput
                name="note"
                label={th('preserveNote')}
                defaultValue={item.preserveNote ?? ''}
                maxLength={1000}
              />
              <div className={styles.actions}>
                {!item.decidedAt ? (
                  <>
                    <SubmitButton
                      size="sm"
                      name="decision"
                      value="REMOVE"
                      confirm={t('confirm.removeHeld')}
                    >
                      {th('decideRemoved')}
                    </SubmitButton>
                    <SubmitButton size="sm" variant="secondary" name="decision" value="NO_ACTION">
                      {th('decideNoAction')}
                    </SubmitButton>
                  </>
                ) : null}
                <SubmitButton
                  size="sm"
                  variant="secondary"
                  name="decision"
                  value={item.preserve ? 'preserveOff' : 'preserveOn'}
                >
                  {item.preserve ? th('unpreserve') : th('preserve')}
                </SubmitButton>
              </div>
            </ActionForm>
          </div>
        </article>
      ))}
    </section>
  );
}

export async function AdminSocialStatsTab({ locale }: { locale: SiteLocale }) {
  const ts = await getTranslations({ locale, namespace: 'AdminSwipe.social' });
  const loaded = await loadAdmin(locale, listAdminSocialStats());
  const stats = loaded.ok ? loaded.data : [];

  return (
    <div className={styles.stack}>
      <section className={styles.panel}>
        <h2 className={styles.panelTitle}>{ts('statsTitle')}</h2>
        {!loaded.ok ? <AdminLoadError href="/admin/swipe?tab=social" /> : null}
        {loaded.ok && stats.length === 0 ? (
          <p className={styles.muted}>{ts('statsEmpty')}</p>
        ) : null}
        {stats.length > 0 ? (
          <ul>
            {stats.slice(0, 60).map((row) => (
              <li key={`${row.day}-${row.key}`}>
                <code>{row.day}</code> · <code>{row.key}</code>: <strong>{row.count}</strong>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </div>
  );
}

export async function AdminNowTab({ locale }: { locale: SiteLocale }) {
  const t = await getTranslations({ locale, namespace: 'AdminSwipe' });
  const nothing = (await getTranslations({ locale, namespace: 'Admin' }))('nothingHere');
  const tn = await getTranslations({ locale, namespace: 'AdminSwipe.now' });
  const ti = await getTranslations({ locale, namespace: 'Swipe.now.intentions' });
  const [loadedNow, loadedCities] = await Promise.all([
    loadAdmin(locale, listAdminNow()),
    loadAdmin(locale, listAdminNowCities()),
  ]);
  const items = loadedNow.ok ? loadedNow.data : [];
  const cities = loadedCities.ok ? loadedCities.data : [];

  const countryOptions = PLACE_COUNTRIES.map((code) => ({ value: code, label: code }));

  return (
    <div className={styles.stack}>
      <section className={styles.panel}>
        <h2 className={styles.panelTitle}>{t('tabs.now')}</h2>
        {!loadedNow.ok ? <AdminLoadError href="/admin/swipe?tab=now" /> : null}
        {loadedNow.ok && items.length === 0 ? (
          <EmptyState compact headingLevel={3} title={nothing} body={tn('empty')} />
        ) : null}
        {items.map((item) => (
          <article key={item.id} className={swipe.item}>
            <div className={swipe.body}>
              <p>
                <Link href={`/admin/adult/users/${item.userId}`}>
                  <strong>{item.nickname}</strong>
                </Link>{' '}
                · {item.cityName} ({item.countryCode}) · {ti(item.intention)}
                {item.reviewedAt ? ` · ${tn('reviewedBadge')}` : ` · ${tn('unreviewedBadge')}`}
              </p>
              {item.line ? <p className={styles.prewrap}>{item.line}</p> : null}
              <p className={styles.muted}>
                {tn('started')}: {formatDateTime(item.startedAt, locale)} · {tn('expires')}:{' '}
                {formatDateTime(item.expiresAt, locale)}
              </p>
              <ActionForm action={nowModAction.bind(null, locale, item.id)} className={styles.form}>
                <FormInput name="reason" label={tn('endReason')} maxLength={300} />
                <div className={styles.actions}>
                  {!item.reviewedAt ? (
                    <SubmitButton size="sm" variant="secondary" name="decision" value="reviewed">
                      {tn('markReviewed')}
                    </SubmitButton>
                  ) : null}
                  <SubmitButton size="sm" name="decision" value="end" confirm={t('confirm.endNow')}>
                    {tn('end')}
                  </SubmitButton>
                </div>
              </ActionForm>
            </div>
          </article>
        ))}
      </section>

      <section className={styles.panel}>
        <h2 className={styles.panelTitle}>{tn('citiesTitle')}</h2>
        <ActionForm action={addNowCityAction.bind(null, locale)} className={styles.form}>
          <FormSelect
            name="countryCode"
            label={tn('countryLabel')}
            options={countryOptions}
            defaultValue="ES"
          />
          <FormInput name="name" label={tn('cityNameLabel')} maxLength={120} required />
          <div className={styles.actions}>
            <SubmitButton size="sm">{tn('addCity')}</SubmitButton>
          </div>
        </ActionForm>
        {!loadedCities.ok ? <AdminLoadError href="/admin/swipe?tab=now" /> : null}
        {loadedCities.ok && cities.length === 0 ? (
          <p className={styles.muted}>{tn('citiesEmpty')}</p>
        ) : null}
        {cities.map((city) => (
          <article key={city.id} className={swipe.item}>
            <div className={swipe.body}>
              <p>
                <strong>
                  {city.name} ({city.countryCode})
                </strong>{' '}
                · <code>{city.id}</code>
              </p>
            </div>
          </article>
        ))}
      </section>
    </div>
  );
}

/** A Live has no limit of duration, so a review of it holds for a time, not for ever. */
const reviewHolds = (item: AdminLiveItem) =>
  item.reviewHoldsUntil !== null && Date.now() < Date.parse(item.reviewHoldsUntil);

export async function AdminLivesTab({ locale, after }: { locale: SiteLocale; after?: string }) {
  const t = await getTranslations({ locale, namespace: 'AdminSwipe' });
  const nothing = (await getTranslations({ locale, namespace: 'Admin' }))('nothingHere');
  const tl = await getTranslations({ locale, namespace: 'AdminSwipe.lives' });
  const loaded = await loadAdmin(locale, listAdminLives());
  const items = loaded.ok ? loaded.data : [];
  // The schedules are asked after the Lives: an API from before them answers 404, and only that is
  // "it does not know them"; any other failure is said as the tab says its own.
  const scheduled = await loadAdmin(
    locale,
    listAdminLiveSchedules(after).catch((error: unknown) => {
      if (isApiError(error) && error.status === 404) return { items: [], next: null };
      throw error;
    }),
  );
  const schedules = scheduled.ok ? scheduled.data.items : [];
  const next = scheduled.ok ? scheduled.data.next : null;

  return (
    <section className={styles.panel}>
      <h2 className={styles.panelTitle}>{t('tabs.lives')}</h2>
      {!loaded.ok || !scheduled.ok ? <AdminLoadError href="/admin/swipe?tab=lives" /> : null}
      {loaded.ok && items.length === 0 ? (
        <EmptyState compact headingLevel={3} title={nothing} body={tl('empty')} />
      ) : null}
      {items.map((item) => (
        <article key={item.id} className={swipe.item}>
          <div className={swipe.body}>
            <p>
              <Link href={`/admin/adult/users/${item.host.id}`}>
                <strong>{item.host.nickname}</strong>
              </Link>{' '}
              · {item.host.email} · {item.audience} ·{' '}
              {tl('viewers', { count: item.viewerCount, peak: item.peakViewers })}
              {' · '}
              {!item.reviewedAt
                ? tl('unreviewedBadge')
                : tl(reviewHolds(item) ? 'reviewedUntil' : 'reviewExpired', {
                    time: formatDateTime(item.reviewHoldsUntil, locale),
                  })}
            </p>
            <p className={styles.prewrap}>{item.title || t('noTitle')}</p>
            <p className={styles.muted}>
              {tl('started')}: {formatDateTime(item.startedAt, locale)}
            </p>
            <ActionForm action={liveModAction.bind(null, locale, item.id)} className={styles.form}>
              <FormInput name="reason" label={tl('endReason')} maxLength={300} />
              <div className={styles.actions}>
                <SubmitButton size="sm" variant="secondary" name="decision" value="reviewed">
                  {tl(item.reviewedAt ? 'reviewAgain' : 'markReviewed')}
                </SubmitButton>
                <SubmitButton size="sm" name="decision" value="end" confirm={t('confirm.endLive')}>
                  {tl('end')}
                </SubmitButton>
              </div>
            </ActionForm>
          </div>
        </article>
      ))}
      {schedules.length > 0 ? (
        <>
          <h3 className={styles.panelTitle}>{tl('scheduled')}</h3>
          {schedules.map((item) => (
            <article key={item.id} className={swipe.item}>
              <div className={swipe.body}>
                <p>
                  <Link href={`/admin/adult/users/${item.host.id}`}>
                    <strong>{item.host.nickname}</strong>
                  </Link>{' '}
                  · {item.host.email}
                </p>
                <p className={styles.prewrap}>{item.title || t('noTitle')}</p>
                <p className={styles.muted}>
                  {tl('startsAt')}: {formatDateTime(item.startsAt, locale)}
                </p>
                <ActionForm
                  action={liveScheduleRemoveAction.bind(null, locale, item.id)}
                  className={styles.form}
                >
                  <div className={styles.actions}>
                    <SubmitButton size="sm" confirm={t('confirm.removeSchedule')}>
                      {tl('removeSchedule')}
                    </SubmitButton>
                  </div>
                </ActionForm>
              </div>
            </article>
          ))}
          {next ? (
            <Link href={`/admin/swipe?tab=lives&after=${encodeURIComponent(next)}`}>
              {tl('moreSchedules')}
            </Link>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
