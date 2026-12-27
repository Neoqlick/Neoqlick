import { getTranslations } from 'next-intl/server';
import { getAdultReasonText } from '@/lib/adult-reason';
import { ActionForm, FormCheckbox, FormSelect, FormTextarea } from '@/components/app/ActionForm';
import styles from '@/components/app/app.module.css';
import { AdultVerificationQueue } from '@/components/adult/AdultVerificationQueue';
import { AlsoReported } from '@/components/adult/AlsoReported';
import { ReviewSuspensions } from '@/components/adult/ReviewSuspensions';
import { AdminLoadError } from '@/components/app/AdminLoadError';
import { PageHeader } from '@/components/app/PageHeader';
import { Tabs } from '@/components/ui/Tabs';
import { Stat, StatGrid } from '@/components/ui/Stat';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { Link } from '@/i18n/navigation';
import { resolveLocale } from '@/i18n/locale';
import {
  getAdminSwipeOverview,
  listAdminSwipePhotos,
  listAdminSwipeReports,
  listAdminSwipeSuspensions,
  listAdminSwipeTakedowns,
  SWIPE_SUSPENSIONS,
} from '@/lib/api/swipe';
import { getAdminSocialHealth } from '@/lib/api/swipe-social';
import { loadAdmin } from '@/lib/admin-load';
import { firstParam, formatDateTime } from '@/lib/format';
import {
  liftAction,
  photoAction,
  reportAction,
  reportExtraAction,
  takedownAction,
  takedownOpenCaseAction,
} from './actions';
import {
  ArchiveBanner,
  CaseCopies,
  CaseImages,
  HighlightMarks,
  PhotoDecision,
  PhotoMarks,
} from './parts';
import {
  AdminAppealsTab,
  AdminFlashesTab,
  AdminHeldCasesTab,
  AdminLivesTab,
  AdminNowTab,
  AdminSocialHealthBanner,
  AdminSocialStatsTab,
} from './social-tabs';
import { AdminRecordingsTab } from './recordings-tab';
import { comparesWithVerification } from '@/lib/swipe-admin';
import { reporterLine } from '@/lib/swipe-reporter';
import swipe from './swipe-admin.module.css';

type PageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{
    tab?: string | string[];
    bucket?: string | string[];
    after?: string | string[];
  }>;
};

const TABS = [
  'queue',
  'reports',
  'takedowns',
  'flashes',
  'now',
  'lives',
  'recordings',
  'appeals',
  'heldCases',
  'social',
  'live',
  'suspended',
  'history',
  'rejected',
] as const;
type Tab = (typeof TABS)[number];

/**
 * Swipe's moderation: photos are live at once; the team looks at what is reported and at the
 * verification photos (the badge).
 */
export default async function AdminSwipePage({ params, searchParams }: PageProps) {
  const locale = resolveLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'AdminSwipe' });
  const tr = await getTranslations({ locale, namespace: 'Swipe.report.reasons' });
  const tm = await getTranslations({ locale, namespace: 'Swipe.matches' });
  const reasonText = await getAdultReasonText(locale);
  const query = await searchParams;
  const requested = firstParam(query.tab);
  const tab: Tab = TABS.find((value) => value === requested) ?? 'queue';
  const rawBucket = firstParam(query.bucket);
  const bucket: 'new' | 'hidden' | 'held' =
    rawBucket === 'new' || rawBucket === 'held' ? rawBucket : 'hidden';
  const [overview, healthLoaded] = await Promise.all([
    getAdminSwipeOverview(),
    loadAdmin(locale, getAdminSocialHealth()),
  ]);
  const socialHealth = healthLoaded.ok ? healthLoaded.data : null;
  const img = (kind: 'photo' | 'verification', id: string) =>
    `/${locale}/admin/swipe/img/${kind}/${id}`;
  const durations = [
    { value: '', label: t('noSuspension') },
    ...SWIPE_SUSPENSIONS.map((value) => ({ value, label: t(`durations.${value}`) })),
  ];

  const cards = [
    { label: t('stats.pendingVerifications'), value: overview.pendingVerifications },
    { label: t('stats.openReports'), value: overview.openReports },
    { label: t('stats.openTakedowns'), value: overview.openTakedowns },
    { label: t('stats.livePhotos'), value: overview.livePhotos },
    { label: t('stats.members'), value: overview.members },
    { label: t('stats.uploaders'), value: overview.uploaders },
    { label: t('stats.matches'), value: overview.matches },
    ...(overview.heldRecordings === undefined
      ? []
      : [{ label: t('stats.heldRecordings'), value: overview.heldRecordings }]),
  ];

  return (
    <div className={styles.stack}>
      <PageHeader title={t('title')} lead={t('lead')} />

      <StatGrid>
        {cards.map((card) => (
          <Stat key={card.label} value={card.value} label={card.label} />
        ))}
      </StatGrid>

      {!healthLoaded.ok ? <AdminLoadError href="/admin/swipe" /> : null}
      <AdminSocialHealthBanner
        health={socialHealth}
        title={t('social.healthTitle')}
        summary={
          socialHealth
            ? t('social.healthSummary', {
                overdueFiles: socialHealth.overdueFiles,
                hiddenFlashes: socialHealth.hiddenFlashes,
                overdueHidden: socialHealth.overdueHiddenFlashes,
                heldFlashes: socialHealth.heldFlashes,
                openAppeals: socialHealth.openAppeals,
                openHeldCases: socialHealth.openHeldCases,
              })
            : ''
        }
      />

      <ArchiveBanner archive={overview.archive} />

      <div className={styles.panel} role="note">
        <strong>{t('ruleTitle')}</strong> {t('rule')}
      </div>

      <Tabs
        variant="segmented"
        label={t('title')}
        items={TABS.map((value) => ({
          href: `/admin/swipe?tab=${value}`,
          label: t(`tabs.${value}`),
          current: value === tab,
        }))}
      />

      {tab === 'queue' ? <AdultVerificationQueue locale={locale} /> : null}

      {tab === 'reports' ? (
        <section className={styles.panel}>
          <h2 className={styles.panelTitle}>{t('tabs.reports')}</h2>
          {(await listAdminSwipeReports('OPEN')).map((report) => (
            <article key={report.id} className={swipe.item}>
              {report.photo && report.photo.status !== 'REJECTED' ? (
                <CaseImages
                  locale={locale}
                  photo={report.photo}
                  ownerId={report.reported.id}
                  hasVerificationPhoto={
                    report.reported.hasVerificationPhoto && comparesWithVerification(report.reason)
                  }
                />
              ) : null}
              <div className={swipe.body}>
                <p>
                  <strong>{tr(report.reason)}</strong> · {formatDateTime(report.createdAt, locale)}
                  {report.photo ? (
                    <>
                      {' '}
                      · <code>{report.photo.ref}</code> ({t(`photoStatus.${report.photo.status}`)})
                    </>
                  ) : null}
                  {report.flash ? (
                    <>
                      {' '}
                      · Flash <code>{report.flash.ref}</code> ({report.flash.status})
                      {report.flash.hasFile ? (
                        <>
                          {' '}
                          ·{' '}
                          <a
                            href={`/${locale}/admin/swipe/img/flash/${report.flash.id}`}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {t('flashes.openFile')}
                          </a>
                        </>
                      ) : null}
                    </>
                  ) : null}
                  {report.nowSnapshot ? (
                    <>
                      {' '}
                      · {t('snapshotNow')} <code>{report.nowSnapshot.cityId}</code> (
                      {report.nowSnapshot.intention})
                    </>
                  ) : null}
                  {report.liveSnapshot ? (
                    <>
                      {' '}
                      · {t('snapshotLive')} ({report.liveSnapshot.audience})
                    </>
                  ) : null}
                </p>
                {report.flash ? (
                  <HighlightMarks locale={locale} highlights={report.flash.highlights} />
                ) : null}
                <p>
                  {t('reported')}:{' '}
                  <Link href={`/admin/adult/users/${report.reported.id}`}>
                    <strong>{report.reported.nickname}</strong>
                  </Link>{' '}
                  · {report.reported.email} ·{' '}
                  {t('reportsAgainst', { count: report.reported.reports })}
                  {report.reported.suspended ? ` · ${t('suspendedNow')}` : ''}{' '}
                  <AlsoReported data={report.reported.alsoReported} />
                </p>
                {report.photo ? <PhotoMarks photo={report.photo} /> : null}
                <CaseCopies locale={locale} copies={report.copies} />
                <p className={styles.muted}>
                  {t('reporter')}: {reporterLine(report.reporter) ?? t('reporterDeleted')}
                  {report.reporter && typeof report.reporter.decided === 'number'
                    ? ` · ${t('reports.reporterRecord', {
                        dismissed: report.reporter.dismissed ?? 0,
                        decided: report.reporter.decided,
                      })}`
                    : ''}
                </p>
                {report.details ? <p className={styles.prewrap}>{report.details}</p> : null}
                {report.nowSnapshot?.line ? (
                  <p className={styles.prewrap}>
                    <strong>{t('snapshotNow')}:</strong> {report.nowSnapshot.line}
                  </p>
                ) : null}
                {report.liveSnapshot ? (
                  <div>
                    <p className={styles.prewrap}>
                      <strong>{t('snapshotLive')}:</strong>{' '}
                      {report.liveSnapshot.title || t('noTitle')}
                    </p>
                    {report.liveSnapshot.commentId ? (
                      <p className={styles.muted}>
                        {t('snapshotLiveComment', { host: report.liveSnapshot.hostNickname })}
                      </p>
                    ) : null}
                    {report.liveSnapshot.transcript.length > 0 ? (
                      <ol className={swipe.transcript}>
                        {report.liveSnapshot.transcript.map((line) => {
                          const reported =
                            !!report.liveSnapshot?.commentId &&
                            line.id === report.liveSnapshot.commentId;
                          return (
                            <li
                              key={`${line.at}-${line.from}-${line.text}`}
                              aria-current={reported ? 'true' : undefined}
                              className={reported ? swipe.reportedLine : undefined}
                            >
                              <strong>{line.from}:</strong>{' '}
                              {line.question ? <em>{t('snapshotQuestion')}</em> : null} {line.text}
                              {reported ? <> ({t('snapshotReportedLine')})</> : null}
                            </li>
                          );
                        })}
                      </ol>
                    ) : null}
                  </div>
                ) : null}
                {report.transcript.length > 0 ? (
                  <ol className={swipe.transcript}>
                    {report.transcript.map((line) => (
                      <li key={`${line.at}-${line.text}`}>
                        <strong>{line.from === 'reporter' ? t('reporter') : t('reported')}:</strong>{' '}
                        {/* A shared Live is a card in the chat: its line has no text. */}
                        {line.liveShare ? <em>{tm('sharedLive')}</em> : line.text}
                      </li>
                    ))}
                  </ol>
                ) : null}
                <ActionForm
                  action={reportAction.bind(null, locale, report.id)}
                  className={styles.form}
                >
                  {report.photo ? (
                    <>
                      <FormCheckbox name="removePhoto" label={t('reports.removePhoto')} />
                      <FormCheckbox
                        name="blockImage"
                        label={t('reports.blockImage')}
                        defaultChecked={
                          report.reason === 'MINOR' || report.reason === 'NON_CONSENSUAL'
                        }
                      />
                    </>
                  ) : null}
                  {report.flash ? (
                    <>
                      <FormCheckbox name="removeFlash" label={t('reports.removeFlash')} />
                      <FormCheckbox
                        name="blockImage"
                        label={t('reports.blockImage')}
                        defaultChecked={
                          report.reason === 'MINOR' || report.reason === 'NON_CONSENSUAL'
                        }
                      />
                    </>
                  ) : null}
                  <FormSelect
                    name="suspend"
                    label={t('reports.suspend')}
                    options={durations}
                    defaultValue=""
                  />
                  <div className={styles.actions}>
                    <SubmitButton size="sm" name="decision" value="act" confirm={t('confirm.act')}>
                      {t('reports.act')}
                    </SubmitButton>
                    <SubmitButton size="sm" variant="secondary" name="decision" value="dismiss">
                      {t('reports.dismiss')}
                    </SubmitButton>
                  </div>
                </ActionForm>
                {(report.reason === 'MINOR' && !report.confirmedAt) ||
                !report.authorityNotifiedAt ? (
                  <ActionForm
                    action={reportExtraAction.bind(null, locale, report.id)}
                    className={styles.form}
                  >
                    <div className={styles.actions}>
                      {report.reason === 'MINOR' && !report.confirmedAt ? (
                        <SubmitButton size="sm" variant="secondary" name="decision" value="confirm">
                          {t('reports.confirmMinor')}
                        </SubmitButton>
                      ) : null}
                      {!report.authorityNotifiedAt ? (
                        <SubmitButton
                          size="sm"
                          variant="secondary"
                          name="decision"
                          value="authorities"
                          confirm={t('confirm.authorities')}
                        >
                          {t('reports.authorities')}
                        </SubmitButton>
                      ) : null}
                    </div>
                  </ActionForm>
                ) : null}
              </div>
            </article>
          ))}
        </section>
      ) : null}

      {tab === 'takedowns' ? (
        <section className={styles.panel}>
          <h2 className={styles.panelTitle}>{t('tabs.takedowns')}</h2>
          <p className={styles.muted}>{t('takedowns.lead')}</p>
          {(await listAdminSwipeTakedowns('OPEN')).map((request) => (
            <article key={request.id} className={swipe.item}>
              {request.photo && request.photo.status !== 'REJECTED' ? (
                <CaseImages
                  locale={locale}
                  photo={request.photo}
                  ownerId={request.photo.owner.id}
                  hasVerificationPhoto={request.photo.owner.hasVerificationPhoto}
                />
              ) : null}
              <div className={swipe.body}>
                <p>
                  <strong>{tr(request.reason)}</strong> ·{' '}
                  {formatDateTime(request.createdAt, locale)} · {request.email}
                </p>
                <p className={styles.muted}>
                  {request.photo
                    ? t('takedowns.matched', {
                        ref: request.photo.ref,
                        nickname: request.photo.owner.nickname ?? request.photo.owner.email,
                      })
                    : request.flash
                      ? t('takedowns.matchedFlash', {
                          ref: request.flash.ref,
                          nickname: request.flash.owner.nickname ?? request.flash.owner.email,
                        })
                      : t('takedowns.unmatched', { ref: request.photoRef ?? '—' })}
                </p>
                <p className={styles.prewrap}>{request.details}</p>
                <CaseCopies locale={locale} copies={request.copies} />
                <ActionForm
                  action={takedownAction.bind(null, locale, request.id)}
                  className={styles.form}
                >
                  <FormTextarea
                    name="response"
                    label={t('takedowns.response')}
                    rows={3}
                    maxLength={2000}
                  />
                  <div className={styles.actions}>
                    <SubmitButton
                      size="sm"
                      name="decision"
                      value="remove"
                      disabled={!request.photo && !request.flash}
                      confirm={t('confirm.removeTakedown')}
                    >
                      {t('takedowns.remove')}
                    </SubmitButton>
                    <SubmitButton size="sm" variant="secondary" name="decision" value="close">
                      {t('takedowns.close')}
                    </SubmitButton>
                  </div>
                </ActionForm>
                {request.flash ? (
                  <ActionForm
                    action={takedownOpenCaseAction.bind(null, locale, request.id)}
                    className={styles.form}
                  >
                    <SubmitButton size="sm" variant="secondary">
                      {t('takedowns.openCase')}
                    </SubmitButton>
                  </ActionForm>
                ) : null}
              </div>
            </article>
          ))}
        </section>
      ) : null}

      {tab === 'flashes' ? <AdminFlashesTab locale={locale} bucket={bucket} /> : null}
      {tab === 'now' ? <AdminNowTab locale={locale} /> : null}
      {tab === 'lives' ? <AdminLivesTab locale={locale} after={firstParam(query.after)} /> : null}
      {tab === 'recordings' ? <AdminRecordingsTab locale={locale} /> : null}
      {tab === 'appeals' ? <AdminAppealsTab locale={locale} /> : null}
      {tab === 'heldCases' ? <AdminHeldCasesTab locale={locale} /> : null}
      {tab === 'social' ? <AdminSocialStatsTab locale={locale} /> : null}

      {tab === 'live' || tab === 'history' ? (
        <section className={styles.panel}>
          <h2 className={styles.panelTitle}>{t(`tabs.${tab}`)}</h2>
          <ul className={swipe.grid}>
            {(await listAdminSwipePhotos(tab === 'live' ? 'LIVE' : 'HIDDEN')).map((photo) => (
              <li key={photo.id} className={swipe.cell}>
                {/* oxlint-disable-next-line nextjs/no-img-element -- private image through the BFF route */}
                <img
                  src={img('photo', photo.id)}
                  alt={t('photos.alt', { ref: photo.ref })}
                  className={swipe.thumb}
                />
                <span>
                  <strong>{photo.owner.nickname}</strong> · <code>{photo.ref}</code>
                  {photo.inAlbum ? ` · 🔒 ${t('albumTag')}` : null}
                </span>
                <PhotoMarks photo={photo} />
                {tab === 'live' ? (
                  <ActionForm
                    action={photoAction.bind(null, locale, photo.id)}
                    className={styles.form}
                  >
                    <SubmitButton size="sm" variant="secondary" name="decision" value="hide">
                      {t('hide')}
                    </SubmitButton>
                  </ActionForm>
                ) : (
                  <PhotoDecision locale={locale} photo={photo} />
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {tab === 'rejected' ? (
        <section className={styles.panel}>
          <h2 className={styles.panelTitle}>{t('tabs.rejected')}</h2>
          <p className={styles.muted}>{t('rejected.lead')}</p>
          <ul className={swipe.grid}>
            {/* A removed photo has no file any more: no image, no link to a 404. */}
            {(await listAdminSwipePhotos('REJECTED')).map((photo) => (
              <li key={photo.id} className={swipe.cell}>
                <span>
                  <strong>{photo.owner.nickname ?? photo.owner.email}</strong> ·{' '}
                  <code>{photo.ref}</code>
                  {photo.inAlbum ? ` · 🔒 ${t('albumTag')}` : null}
                </span>
                {photo.rejectReason ? (
                  <span className={styles.muted}>{photo.rejectReason}</span>
                ) : null}
                <span className={styles.muted}>
                  {photo.reviewedAt ? formatDateTime(photo.reviewedAt, locale) : '—'}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {tab === 'suspended' ? (
        <ReviewSuspensions locale={locale} retryHref="/admin/swipe?tab=suspended" />
      ) : null}

      {tab === 'suspended' ? (
        <section className={styles.panel}>
          <h2 className={styles.panelTitle}>{t('tabs.suspended')}</h2>
          {(await listAdminSwipeSuspensions()).map((item) => (
            <article key={item.user.id} className={swipe.item}>
              <div className={swipe.body}>
                <p>
                  <Link href={`/admin/adult/users/${item.user.id}`}>
                    <strong>{item.nickname ?? item.user.name}</strong>
                  </Link>{' '}
                  · {item.user.email}
                </p>
                <p className={styles.muted}>
                  {item.reason ? reasonText(item.reason) : '—'} ·{' '}
                  {item.until ? formatDateTime(item.until, locale) : t('durations.permanent')}
                </p>
                <ActionForm action={liftAction.bind(null, locale, item.user.id)}>
                  <SubmitButton size="sm" variant="secondary">
                    {t('lift')}
                  </SubmitButton>
                </ActionForm>
              </div>
            </article>
          ))}
        </section>
      ) : null}
    </div>
  );
}
