import { getTranslations } from 'next-intl/server';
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
import { Link } from '@/i18n/navigation';
import type { SiteLocale } from '@/i18n/routing';
import {
  listAdminAppeals,
  listAdminFlashes,
  listAdminHeldCases,
  listAdminLives,
  listAdminNow,
  listAdminNowCities,
  listAdminSocialInvites,
  listAdminSocialStats,
  listAdminSocialSwitches,
  type AdminSocialHealth,
} from '@/lib/api/swipe-social';
import { PLACE_COUNTRIES } from '@/lib/countries';
import { formatDateTime } from '@/lib/format';
import {
  addInviteAction,
  addNowCityAction,
  appealDecisionAction,
  flashModAction,
  heldCaseAction,
  liveModAction,
  nowCityStageAction,
  nowModAction,
  removeInviteAction,
  socialSwitchAction,
} from './actions';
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
  const ts = await getTranslations({ locale, namespace: 'AdminSwipe.flashes' });
  const items = await listAdminFlashes(bucket).catch(() => []);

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
      {items.length === 0 ? <p className={styles.muted}>{ts('empty')}</p> : null}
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
                    <SubmitButton size="sm" variant="outline" name="decision" value="reviewed">
                      {ts('reviewed')}
                    </SubmitButton>
                    <SubmitButton size="sm" variant="outline" name="decision" value="hide">
                      {t('hide')}
                    </SubmitButton>
                  </>
                ) : null}
                {flash.status === 'HIDDEN' ? (
                  <SubmitButton size="sm" variant="outline" name="decision" value="restore">
                    {ts('restore')}
                  </SubmitButton>
                ) : null}
                {flash.status === 'HELD' ? (
                  <SubmitButton size="sm" variant="outline" name="decision" value="release">
                    {ts('release')}
                  </SubmitButton>
                ) : null}
                {flash.status !== 'REMOVED' && flash.status !== 'EXPIRED' ? (
                  <SubmitButton size="sm" name="decision" value="remove">
                    {t('removeForGood')}
                  </SubmitButton>
                ) : null}
                <SubmitButton
                  size="sm"
                  variant="outline"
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
  const ta = await getTranslations({ locale, namespace: 'AdminSwipe.appeals' });
  const tk = await getTranslations({ locale, namespace: 'Swipe.notices.kinds' });
  const tn = await getTranslations({ locale, namespace: 'Swipe.notices' });
  const items = await listAdminAppeals('OPEN').catch(() => []);

  return (
    <section className={styles.panel}>
      <h2 className={styles.panelTitle}>{t('tabs.appeals')}</h2>
      {items.length === 0 ? <p className={styles.muted}>{ta('empty')}</p> : null}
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
                <SubmitButton size="sm" variant="outline" name="decision" value="reject">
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
  const th = await getTranslations({ locale, namespace: 'AdminSwipe.heldCases' });
  const items = await listAdminHeldCases().catch(() => []);

  return (
    <section className={styles.panel}>
      <h2 className={styles.panelTitle}>{t('tabs.heldCases')}</h2>
      <p className={styles.muted}>{th('lead')}</p>
      {items.length === 0 ? <p className={styles.muted}>{th('empty')}</p> : null}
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
                    <SubmitButton size="sm" name="decision" value="REMOVE">
                      {th('decideRemoved')}
                    </SubmitButton>
                    <SubmitButton size="sm" variant="outline" name="decision" value="NO_ACTION">
                      {th('decideNoAction')}
                    </SubmitButton>
                  </>
                ) : null}
                <SubmitButton
                  size="sm"
                  variant="outline"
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

export async function AdminSocialSwitchTab({ locale }: { locale: SiteLocale }) {
  const t = await getTranslations({ locale, namespace: 'AdminSwipe' });
  const ts = await getTranslations({ locale, namespace: 'AdminSwipe.social' });
  const [switches, invites, stats] = await Promise.all([
    listAdminSocialSwitches().catch(() => []),
    listAdminSocialInvites().catch(() => []),
    listAdminSocialStats().catch(() => []),
  ]);

  const stages = (['OFF', 'TEAM', 'INVITED', 'EVERYONE'] as const).map((value) => ({
    value,
    label: ts(`stages.${value}`),
  }));

  return (
    <div className={styles.stack}>
      <section className={styles.panel}>
        <h2 className={styles.panelTitle}>{t('tabs.social')}</h2>
        {switches.map((row) => (
          <article key={row.feature} className={swipe.item}>
            <div className={swipe.body}>
              <p>
                <strong>{row.feature}</strong> · {ts('effective')}:{' '}
                <code>{ts(`stages.${row.effectiveStage}`)}</code> · {ts('statusReady')}:{' '}
                {row.ready ? ts('yes') : ts('no')} · {ts('statusLaunchConfirmed')}:{' '}
                {row.launchConfirmed ? ts('yes') : ts('no')} · {ts('statusKilled')}:{' '}
                {row.killed ? ts('yes') : ts('no')}
              </p>
              <ActionForm
                action={socialSwitchAction.bind(null, locale, row.feature)}
                className={styles.form}
              >
                <FormSelect
                  name="stage"
                  label={ts('stageLabel')}
                  options={stages}
                  defaultValue={row.stage}
                />
                <div className={styles.actions}>
                  <SubmitButton size="sm">{ts('saveStage')}</SubmitButton>
                </div>
              </ActionForm>
            </div>
          </article>
        ))}
      </section>

      <section className={styles.panel}>
        <h2 className={styles.panelTitle}>{ts('invitesTitle')}</h2>
        <ActionForm action={addInviteAction.bind(null, locale)} className={styles.form}>
          <FormSelect
            name="feature"
            label={ts('featureLabel')}
            options={[
              { value: 'FLASH', label: 'FLASH' },
              { value: 'NOW', label: 'NOW' },
              { value: 'LIVE', label: 'LIVE' },
            ]}
            defaultValue="FLASH"
          />
          <FormInput name="email" type="email" label={ts('inviteEmail')} required />
          <div className={styles.actions}>
            <SubmitButton size="sm">{ts('addInvite')}</SubmitButton>
          </div>
        </ActionForm>
        {invites.map((inv) => (
          <article key={`${inv.feature}-${inv.userId}`} className={swipe.item}>
            <div className={swipe.body}>
              <p>
                <strong>{inv.feature}</strong> · {inv.email} ({inv.name}) ·{' '}
                {formatDateTime(inv.createdAt, locale)}
              </p>
              <ActionForm action={removeInviteAction.bind(null, locale, inv.feature, inv.userId)}>
                <SubmitButton size="sm" variant="outline">
                  {ts('removeInvite')}
                </SubmitButton>
              </ActionForm>
            </div>
          </article>
        ))}
      </section>

      <section className={styles.panel}>
        <h2 className={styles.panelTitle}>{ts('statsTitle')}</h2>
        {stats.length === 0 ? (
          <p className={styles.muted}>{ts('statsEmpty')}</p>
        ) : (
          <ul>
            {stats.slice(0, 60).map((row) => (
              <li key={`${row.day}-${row.key}`}>
                <code>{row.day}</code> · <code>{row.key}</code>: <strong>{row.count}</strong>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export async function AdminNowTab({ locale }: { locale: SiteLocale }) {
  const t = await getTranslations({ locale, namespace: 'AdminSwipe' });
  const tn = await getTranslations({ locale, namespace: 'AdminSwipe.now' });
  const ts = await getTranslations({ locale, namespace: 'AdminSwipe.social' });
  const ti = await getTranslations({ locale, namespace: 'Swipe.now.intentions' });
  const [items, cities] = await Promise.all([
    listAdminNow().catch(() => []),
    listAdminNowCities().catch(() => []),
  ]);

  const stages = (['OFF', 'TEAM', 'INVITED', 'EVERYONE'] as const).map((value) => ({
    value,
    label: ts(`stages.${value}`),
  }));
  const countryOptions = PLACE_COUNTRIES.map((code) => ({ value: code, label: code }));

  return (
    <div className={styles.stack}>
      <section className={styles.panel}>
        <h2 className={styles.panelTitle}>{t('tabs.now')}</h2>
        {items.length === 0 ? <p className={styles.muted}>{tn('empty')}</p> : null}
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
                    <SubmitButton size="sm" variant="outline" name="decision" value="reviewed">
                      {tn('markReviewed')}
                    </SubmitButton>
                  ) : null}
                  <SubmitButton size="sm" name="decision" value="end">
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
        {cities.length === 0 ? <p className={styles.muted}>{tn('citiesEmpty')}</p> : null}
        {cities.map((city) => (
          <article key={city.id} className={swipe.item}>
            <div className={swipe.body}>
              <p>
                <strong>
                  {city.name} ({city.countryCode})
                </strong>{' '}
                · <code>{city.id}</code>
              </p>
              <ActionForm
                action={nowCityStageAction.bind(null, locale, city.id)}
                className={styles.form}
              >
                <FormSelect
                  name="stage"
                  label={ts('stageLabel')}
                  options={stages}
                  defaultValue={city.stage}
                />
                <div className={styles.actions}>
                  <SubmitButton size="sm" variant="outline">
                    {ts('saveStage')}
                  </SubmitButton>
                </div>
              </ActionForm>
            </div>
          </article>
        ))}
      </section>
    </div>
  );
}

export async function AdminLivesTab({ locale }: { locale: SiteLocale }) {
  const t = await getTranslations({ locale, namespace: 'AdminSwipe' });
  const tl = await getTranslations({ locale, namespace: 'AdminSwipe.lives' });
  const items = await listAdminLives().catch(() => []);

  return (
    <section className={styles.panel}>
      <h2 className={styles.panelTitle}>{t('tabs.lives')}</h2>
      {items.length === 0 ? <p className={styles.muted}>{tl('empty')}</p> : null}
      {items.map((item) => (
        <article key={item.id} className={swipe.item}>
          <div className={swipe.body}>
            <p>
              <Link href={`/admin/adult/users/${item.host.id}`}>
                <strong>{item.host.nickname}</strong>
              </Link>{' '}
              · {item.host.email} · {item.audience} ·{' '}
              {tl('viewers', { count: item.viewerCount, peak: item.peakViewers })}
              {item.reviewedAt ? ` · ${tl('reviewedBadge')}` : ` · ${tl('unreviewedBadge')}`}
            </p>
            <p className={styles.prewrap}>{item.title}</p>
            <p className={styles.muted}>
              {tl('started')}: {formatDateTime(item.startedAt, locale)}
            </p>
            <ActionForm action={liveModAction.bind(null, locale, item.id)} className={styles.form}>
              <FormInput name="reason" label={tl('endReason')} maxLength={300} />
              <div className={styles.actions}>
                {!item.reviewedAt ? (
                  <SubmitButton size="sm" variant="outline" name="decision" value="reviewed">
                    {tl('markReviewed')}
                  </SubmitButton>
                ) : null}
                <SubmitButton size="sm" name="decision" value="end">
                  {tl('end')}
                </SubmitButton>
              </div>
            </ActionForm>
          </div>
        </article>
      ))}
    </section>
  );
}

export async function AdminLivesTab({ locale }: { locale: SiteLocale }) {
  const t = await getTranslations({ locale, namespace: 'AdminSwipe' });
  const tl = await getTranslations({ locale, namespace: 'AdminSwipe.lives' });
  const items = await listAdminLives().catch(() => []);

  return (
    <section className={styles.panel}>
      <h2 className={styles.panelTitle}>{t('tabs.lives')}</h2>
      {items.length === 0 ? <p className={styles.muted}>{tl('empty')}</p> : null}
      {items.map((item) => (
        <article key={item.id} className={swipe.item}>
          <div className={swipe.body}>
            <p>
              <Link href={`/admin/adult/users/${item.host.id}`}>
                <strong>{item.host.nickname}</strong>
              </Link>{' '}
              · {item.host.email} · {item.audience} ·{' '}
              {tl('viewers', { count: item.viewerCount, peak: item.peakViewers })}
              {item.reviewedAt ? ` · ${tl('reviewedBadge')}` : ` · ${tl('unreviewedBadge')}`}
            </p>
            <p className={styles.prewrap}>{item.title}</p>
            <p className={styles.muted}>
              {tl('started')}: {formatDateTime(item.startedAt, locale)}
            </p>
            <ActionForm
              action={liveModAction.bind(null, locale, item.id)}
              className={styles.form}
            >
              <FormInput name="reason" label={tl('endReason')} maxLength={300} />
              <div className={styles.actions}>
                {!item.reviewedAt ? (
                  <SubmitButton size="sm" variant="outline" name="decision" value="reviewed">
                    {tl('markReviewed')}
                  </SubmitButton>
                ) : null}
                <SubmitButton size="sm" name="decision" value="end">
                  {tl('end')}
                </SubmitButton>
              </div>
            </ActionForm>
          </div>
        </article>
      ))}
    </section>
  );
}
