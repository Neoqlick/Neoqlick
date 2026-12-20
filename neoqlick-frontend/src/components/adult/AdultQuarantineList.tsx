import { getTranslations } from 'next-intl/server';
import { EmptyState } from '@/components/ui/EmptyState';
import {
  holdQuarantineAction,
  reportQuarantineAction,
  verificationAction,
} from '@/app/[locale]/admin/adult/actions';
import { ActionForm, FormInput } from '@/components/app/ActionForm';
import appStyles from '@/components/app/app.module.css';
import { Badge } from '@/components/ui/Badge';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { Link } from '@/i18n/navigation';
import type { AppLocale } from '@/i18n/routing';
import { ADULT_APP_NAMES } from '@/lib/adult';
import { listAdultQuarantine } from '@/lib/api/adult';
import { formatDate } from '@/lib/format';
import styles from './AdultAdmin.module.css';

/** Whole days from now to `iso`, never below 0. */
export function daysLeft(iso: string, now = Date.now()): number {
  return Math.max(0, Math.ceil((Date.parse(iso) - now) / 86_400_000));
}

/**
 * The photos held for 24 hours and the ones in quarantine: metadata only. No route serves these
 * files, so there is nothing to look at: the team records that a case was reported, asks to keep
 * a file for an authority, or finishes a case that stopped halfway.
 */
export async function AdultQuarantineList({ locale }: { locale: AppLocale }) {
  const t = await getTranslations({ locale, namespace: 'AdminAdult.quarantine' });
  const nothing = (await getTranslations({ locale, namespace: 'Admin' }))('nothingHere');
  const items = await listAdultQuarantine();

  return (
    <section className={appStyles.panel} aria-labelledby="adult-quarantine">
      <h2 id="adult-quarantine" className={appStyles.panelTitle}>
        {t('title')}
      </h2>
      <p className={appStyles.muted}>{t('lead')}</p>
      {items.length === 0 ? (
        <EmptyState compact headingLevel={3} title={nothing} body={t('empty')} />
      ) : null}
      {items.map((item) => (
        <article key={item.id} className={styles.item} data-state={item.state}>
          <div className={styles.body}>
            <p>
              <Badge tone={item.state === 'QUARANTINED' ? 'danger' : 'warning'}>
                {t(`state.${item.state}`)}
              </Badge>{' '}
              {item.sourceApp ? ADULT_APP_NAMES[item.sourceApp] : '—'} ·{' '}
              {t('created', { date: formatDate(item.createdAt, locale) })}
            </p>
            <p className={appStyles.muted}>
              {t('deleteAfter', {
                date: formatDate(item.deleteAfter, locale),
                days: daysLeft(item.deleteAfter),
              })}
              {item.holdUntil
                ? ` · ${t('holdUntil', { date: formatDate(item.holdUntil, locale) })}`
                : ''}
            </p>
            {item.state === 'QUARANTINED' ? (
              <p className={appStyles.muted}>
                {item.reportedAt
                  ? t('reported', {
                      date: formatDate(item.reportedAt, locale),
                      ref: item.authorityRef ?? '—',
                    })
                  : t('notReported')}
                {' · '}
                {item.suspendedAt
                  ? t('suspended', { date: formatDate(item.suspendedAt, locale) })
                  : t('notSuspended')}
              </p>
            ) : null}
            {item.unfinished ? (
              <output>
                <strong>{t('unfinished')}</strong>
              </output>
            ) : null}
            <p>
              <Link href={`/admin/adult/users/${item.userId}`}>{t('person')}</Link>
            </p>
            {item.state === 'DECISION_HOLD' ? (
              <ActionForm
                action={verificationAction.bind(null, locale, item.userId)}
                className={appStyles.form}
              >
                <div className={appStyles.actions}>
                  <SubmitButton
                    size="sm"
                    variant="danger"
                    name="decision"
                    value="minor"
                    confirm={t('minorConfirm')}
                  >
                    {t('minor')}
                  </SubmitButton>
                </div>
              </ActionForm>
            ) : null}
            {item.state === 'QUARANTINED' ? (
              <>
                <ActionForm
                  action={reportQuarantineAction.bind(null, locale, item.id)}
                  className={appStyles.form}
                >
                  <FormInput
                    id={`quarantine-ref-${item.id}`}
                    name="authorityRef"
                    label={t('authorityRef')}
                    maxLength={200}
                    defaultValue={item.authorityRef ?? ''}
                  />
                  <div className={appStyles.actions}>
                    <SubmitButton size="sm" variant="secondary">
                      {t('report')}
                    </SubmitButton>
                  </div>
                </ActionForm>
                <ActionForm
                  action={holdQuarantineAction.bind(null, locale, item.id)}
                  className={appStyles.form}
                >
                  <FormInput
                    id={`quarantine-until-${item.id}`}
                    name="holdUntil"
                    type="date"
                    label={t('holdUntilLabel')}
                  />
                  <FormInput
                    id={`quarantine-note-${item.id}`}
                    name="note"
                    label={t('holdNote')}
                    maxLength={500}
                  />
                  <div className={appStyles.actions}>
                    <SubmitButton size="sm" variant="secondary">
                      {t('hold')}
                    </SubmitButton>
                  </div>
                </ActionForm>
              </>
            ) : null}
          </div>
        </article>
      ))}
    </section>
  );
}
