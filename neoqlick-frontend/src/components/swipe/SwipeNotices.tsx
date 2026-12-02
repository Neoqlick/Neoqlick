'use client';

import { useTranslations } from 'next-intl';
import { useActionState } from 'react';
import { submitAppealAction } from '@/app/[locale]/swipe/notices/actions';
import { Alert } from '@/components/ui/Alert';
import type { SiteLocale } from '@/i18n/routing';
import type { SwipeNotice } from '@/lib/api/swipe-social';
import { formatDateTime } from '@/lib/format';
import { initialFormState } from '@/lib/forms';
import styles from './Flash.module.css';

type SwipeNoticesProps = {
  locale: SiteLocale;
  notices: SwipeNotice[];
  nowMs: number;
};

/**
 * Member moderation notices and DSA appeal forms (architecture 6.2.1.8 & 6.2.1.13).
 * Accessible while suspended or on old terms; works with or without JavaScript.
 */
export function SwipeNotices({ locale, notices, nowMs }: SwipeNoticesProps) {
  const t = useTranslations('Swipe.notices');

  if (notices.length === 0) {
    return <p className={styles.viewerText}>{t('empty')}</p>;
  }

  return (
    <ul className={styles.noticeList}>
      {notices.map((notice) => (
        <NoticeItem key={notice.id} locale={locale} notice={notice} nowMs={nowMs} />
      ))}
    </ul>
  );
}

function NoticeItem({
  locale,
  notice,
  nowMs,
}: {
  locale: SiteLocale;
  notice: SwipeNotice;
  nowMs: number;
}) {
  const t = useTranslations('Swipe.notices');
  const [state, formAction, pending] = useActionState(
    submitAppealAction.bind(null, locale, notice.id),
    initialFormState,
  );
  const canAppeal = !notice.appeal && Date.parse(notice.appealUntil) > nowMs;

  return (
    <li className={styles.noticeCard}>
      <div className={styles.noticeMeta}>
        <span className={styles.pill}>{t(`kinds.${notice.kind}`)}</span>
        <span>{formatDateTime(notice.createdAt, locale)}</span>
        {notice.flashRef ? (
          <span>
            · <code>{notice.flashRef}</code>
          </span>
        ) : null}
        {notice.automatic ? <span>· {t('automatic')}</span> : null}
        {notice.reversedAt ? (
          <span>· {t('reversed', { when: formatDateTime(notice.reversedAt, locale) })}</span>
        ) : null}
      </div>

      <p className={styles.viewerText}>
        <strong>{t('ruleLabel')}:</strong> {notice.ruleText}
      </p>
      <p className={styles.viewerText}>
        <strong>{t('factsLabel')}:</strong> {notice.facts}
      </p>
      {notice.reason ? (
        <p className={styles.viewerText}>
          <strong>{t('reasonLabel')}:</strong> {notice.reason}
        </p>
      ) : null}

      {notice.appeal ? (
        <div className={styles.appealBox}>
          <p className={styles.viewerText}>
            <strong>{t(`appealStatus.${notice.appeal.status}`)}</strong> ·{' '}
            {formatDateTime(notice.appeal.createdAt, locale)}
          </p>
          <p className={styles.viewerText}>{notice.appeal.message}</p>
          {notice.appeal.answer ? (
            <p className={styles.viewerText}>
              <strong>{t('teamAnswer')}:</strong> {notice.appeal.answer}
            </p>
          ) : null}
        </div>
      ) : canAppeal ? (
        <form action={formAction} className={styles.appealBox}>
          <label htmlFor={`appeal-${notice.id}`} className={styles.label}>
            {t('appealPrompt')}
          </label>
          <textarea
            id={`appeal-${notice.id}`}
            name="message"
            className={styles.appealTextarea}
            minLength={10}
            maxLength={2000}
            required
            defaultValue={state.values?.message ?? ''}
            placeholder={t('appealPlaceholder')}
          />
          {state.fieldErrors?.message ? (
            <p className={styles.errorText} role="alert">
              {state.fieldErrors.message}
            </p>
          ) : null}
          {state.message ? (
            <Alert tone={state.status === 'success' ? 'success' : 'error'}>{state.message}</Alert>
          ) : null}
          <div>
            <button type="submit" className={styles.primaryButton} disabled={pending}>
              {pending ? t('submitting') : t('submit')}
            </button>
          </div>
          <p className={styles.reactionsNote}>
            {t('appealUntil', { when: formatDateTime(notice.appealUntil, locale) })}
          </p>
        </form>
      ) : (
        <p className={styles.reactionsNote}>{t('appealClosed')}</p>
      )}
    </li>
  );
}
