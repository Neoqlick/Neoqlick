import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ActionForm, FormCheckbox } from '@/components/app/ActionForm';
import { Alert } from '@/components/ui/Alert';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { SubmitButton } from '@/components/ui/SubmitButton';
import styles from '@/components/cruising/Cruising.module.css';
import card from '@/components/cruising/CruisingCard.module.css';
import { Link } from '@/i18n/navigation';
import { resolveCruisingLocale } from '@/i18n/locale';
import { getCruisingStatus, listMyCruisingSpots } from '@/lib/api/cruising';
import { requireUser } from '@/lib/auth/session';
import { countryName, spotHref, type CruisingSpotStatus } from '@/lib/cruising';
import { firstParam, formatDate } from '@/lib/format';
import adult from '@/components/adult/adult.module.css';
import { deleteSpotAction, emailAlertsAction } from '../actions';
import { CruisingGate } from '../Gate';
import { Page } from '@/components/ui/Page';

/** Behind the account: kept out of search results. */
export const metadata: Metadata = { robots: { index: false, follow: false } };

type PageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ sent?: string | string[]; saved?: string | string[] }>;
};

const TONES: Record<CruisingSpotStatus, BadgeTone> = {
  PENDING: 'warning',
  LIVE: 'success',
  REJECTED: 'danger',
  HIDDEN: 'neutral',
  REMOVED: 'danger',
};

/** The spots I proposed: where each stands, why one was rejected, and what I can still change. */
export default async function CruisingMySpotsPage({ params, searchParams }: PageProps) {
  const locale = resolveCruisingLocale((await params).locale);
  const query = await searchParams;
  await requireUser(locale, `/${locale}/cruising/my-spots`);
  const status = await getCruisingStatus();
  const gate = await CruisingGate({ locale, status });
  if (gate) return gate;
  const t = await getTranslations({ locale, namespace: 'Cruising.mySpots' });
  const tt = await getTranslations({ locale, namespace: 'Cruising.types' });
  const spots = await listMyCruisingSpots();

  return (
    <Page width="default" className={adult.flow}>
      <h1 className={adult.pageTitle}>{t('title')}</h1>
      <p className={adult.muted}>{t('lead')}</p>
      {firstParam(query.sent) ? <Alert tone="success">{t('sent')}</Alert> : null}
      {firstParam(query.saved) ? <Alert tone="success">{t('saved')}</Alert> : null}
      {spots.length === 0 ? (
        <EmptyState
          title={t('emptyTitle')}
          body={t('emptyBody')}
          action={<Button href="/cruising/new">{t('propose')}</Button>}
        />
      ) : (
        <>
          <p>
            <Button href="/cruising/new">{t('propose')}</Button>
          </p>
          <ul className={card.grid}>
            {spots.map((spot) => {
              const editable = spot.status === 'PENDING' || spot.status === 'REJECTED';
              return (
                <li key={spot.id} className={card.card}>
                  <h2 className={card.title}>
                    {spot.status === 'LIVE' ? (
                      <Link href={spotHref(spot.slug)} className={adult.inlineLink}>
                        {spot.name}
                      </Link>
                    ) : (
                      spot.name
                    )}{' '}
                    <Badge tone={TONES[spot.status]}>{t(`status.${spot.status}`)}</Badge>
                  </h2>
                  <p className={card.meta}>
                    <span className={styles.typeTag}>{tt(spot.type)}</span>
                    <span>
                      {spot.city}, {countryName(spot.countryCode, locale)}
                    </span>
                    <span>{t('proposedOn', { date: formatDate(spot.createdAt, locale) })}</span>
                  </p>
                  <p className={adult.muted}>{t(`explain.${spot.status}`)}</p>
                  {spot.status === 'REJECTED' || spot.status === 'REMOVED' ? (
                    <p className={adult.answer}>
                      <strong>{t('rejectReason')}:</strong> {spot.rejectReason ?? t('noReason')}
                    </p>
                  ) : null}
                  {editable ? (
                    <div className={styles.rowActions}>
                      <Button href={`/cruising/my-spots/${spot.id}`} variant="secondary" size="sm">
                        {spot.status === 'REJECTED' ? t('editAndResend') : t('edit')}
                      </Button>
                      <ActionForm action={deleteSpotAction.bind(null, locale, spot.id)}>
                        <SubmitButton variant="secondary" size="sm" pendingLabel={t('deleting')}>
                          {t('delete')}
                        </SubmitButton>
                      </ActionForm>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </>
      )}
      <section className={adult.panel} aria-labelledby="cruising-alerts">
        <h2 id="cruising-alerts" className={adult.sectionTitle}>
          {t('alertsTitle')}
        </h2>
        <ActionForm action={emailAlertsAction.bind(null, locale)}>
          <FormCheckbox
            name="emailAlerts"
            label={t('alertsLabel')}
            hint={t('alertsHint')}
            defaultChecked={status.emailAlerts}
          />
          <SubmitButton variant="secondary" size="sm" pendingLabel={t('alertsSaving')}>
            {t('alertsSave')}
          </SubmitButton>
        </ActionForm>
      </section>
    </Page>
  );
}
