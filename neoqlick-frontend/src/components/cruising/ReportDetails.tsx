import { getTranslations } from 'next-intl/server';
import { reportAction } from '@/app/[locale]/cruising/actions';
import adult from '@/components/adult/adult.module.css';
import { ActionForm, FormSelect, FormTextarea } from '@/components/app/ActionForm';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { AppLocale } from '@/i18n/routing';
import { COMMUNITY_REPORT_REASONS } from '@/lib/cruising-community';
import { ROOM_REPORT_REASONS } from '@/lib/cruising-rooms';
import {
  MEDIA_REPORT_REASONS,
  PERSON_REPORT_REASONS,
  PROFILE_REPORT_REASONS,
  REPORT_REASONS,
} from '@/lib/cruising';
import styles from './Cruising.module.css';

type ReportDetailsProps = {
  locale: AppLocale;
  /** What is reported; a `correction` is a report of a spot for wrong information. */
  kind:
    | 'spot'
    | 'review'
    | 'correction'
    | 'profile'
    | 'conversation'
    | 'media'
    | 'meetup'
    | 'alert'
    | 'roomMessage';
  /**
   * The id of the spot, review, conversation, photo/video, meetup or safety alert, or the nickname
   * of a profile.
   */
  id: string;
};

/**
 * A "Report" (or "Suggest a correction") that opens a small form, with no JavaScript needed. For
 * members who have entered: the form's action is checked by the API again.
 */
export async function ReportDetails({ locale, kind, id }: ReportDetailsProps) {
  const t = await getTranslations({ locale, namespace: 'Cruising.report' });
  const reasons =
    kind === 'spot' || kind === 'correction'
      ? REPORT_REASONS
      : kind === 'media'
        ? MEDIA_REPORT_REASONS
        : kind === 'profile'
          ? PROFILE_REPORT_REASONS
          : kind === 'meetup' || kind === 'alert'
            ? COMMUNITY_REPORT_REASONS
            : kind === 'roomMessage'
              ? ROOM_REPORT_REASONS
              : PERSON_REPORT_REASONS;
  const correction = kind === 'correction';
  // Several of these forms share a page: their controls need ids of their own.
  const prefix = `report-${kind}-${id}`;
  return (
    <details className={styles.disclosure}>
      <summary>{correction ? t('correctionOpen') : t('open')}</summary>
      <ActionForm action={reportAction.bind(null, locale, { kind, id })} className={adult.form}>
        {correction ? (
          <p className={adult.muted}>{t('correctionLead')}</p>
        ) : (
          <>
            {/* A report on a person or a conversation hides nothing: the team decides. */}
            {kind !== 'profile' && kind !== 'conversation' ? (
              <p className={adult.muted}>{t('hint')}</p>
            ) : null}
            <FormSelect
              name="reason"
              id={`${prefix}-reason`}
              label={t('reason')}
              placeholder={t('reasonPlaceholder')}
              options={reasons.map((value) => ({ value, label: t(`reasons.${value}`) }))}
              required
            />
          </>
        )}
        <FormTextarea
          name="details"
          id={`${prefix}-details`}
          label={correction ? t('correctionDetails') : t('details')}
          hint={correction ? t('correctionHint') : undefined}
          optionalLabel={correction ? undefined : t('optional')}
          rows={3}
          maxLength={1000}
          required={correction}
        />
        <SubmitButton size="sm" variant="secondary" pendingLabel={t('sending')}>
          {correction ? t('correctionSend') : t('send')}
        </SubmitButton>
      </ActionForm>
    </details>
  );
}
