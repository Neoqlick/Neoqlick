import { getTranslations } from 'next-intl/server';
import { ActionForm, FormCheckbox } from '@/components/app/ActionForm';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { Link } from '@/i18n/navigation';
import type { AppLocale } from '@/i18n/routing';
import type { SwipeStatus } from '@/lib/api/swipe';
import { getAdultReasonText } from '@/lib/adult-reason';
import { CONTACT_EMAIL } from '@/lib/brand';
import { formatDateTime } from '@/lib/format';
import { SWIPE_TERMS_VERSION } from '@/lib/swipe-terms';
import adult from '@/components/adult/adult.module.css';
import { onboardAction } from './actions';
import { Page } from '@/components/ui/Page';

/**
 * What a signed-in person sees before Swipe's own pages: the suspension, or the 18+ and rules
 * step. Null when they may go on.
 */
export async function SwipeGate({ locale, status }: { locale: AppLocale; status: SwipeStatus }) {
  const t = await getTranslations({ locale, namespace: 'Swipe' });
  const tc = await getTranslations({ locale, namespace: 'Common' });
  if (status.suspended) {
    const reasonText = await getAdultReasonText(locale);
    const until = status.suspension?.until;
    return (
      <Page as="section" width="card" className={adult.panel}>
        <h1 className={adult.pageTitle}>{t('suspended.title')}</h1>
        <p>{t('suspended.body')}</p>
        <dl>
          <dt>{t('suspended.reason')}</dt>
          <dd>
            {status.suspension?.reason
              ? reasonText(status.suspension.reason)
              : t('suspended.noReason')}
          </dd>
          <dt>{t('suspended.until')}</dt>
          <dd>{until ? formatDateTime(until, locale) : t('suspended.untilReviewed')}</dd>
        </dl>
        <p>
          <Link href="/swipe/notices" prefetch={false} className={adult.inlineLink}>
            {t('notices.link')}
          </Link>
        </p>
      </Page>
    );
  }
  if (status.onboarded) return null;
  return (
    <Page as="section" width="card" className={adult.panel}>
      <h1 className={adult.pageTitle}>{t('onboarding.title')}</h1>
      <p className={adult.muted}>{t('onboarding.lead')}</p>
      <div className={adult.warning} role="note">
        <strong>{t('landing.warningTitle')}.</strong> {t('landing.warning')}
      </div>
      <p>{t('rules.recording')}</p>
      <ActionForm action={onboardAction} className={adult.form}>
        <input type="hidden" name="locale" value={locale} />
        <input type="hidden" name="termsVersion" value={SWIPE_TERMS_VERSION} />
        <FormCheckbox
          name="acceptTerms"
          label={t('onboarding.accept')}
          details={t('rules.declaration')}
          detailsLabel={tc('moreInfo')}
          required
        />
        <FormCheckbox
          name="consentSpecialData"
          label={t('onboarding.consent')}
          hint={t('onboarding.consentWithdraw')}
          details={t('onboarding.consentHint')}
          detailsLabel={tc('moreInfo')}
          required
        />
        <p>
          <Link href="/swipe/rules" target="_blank" className={adult.inlineLink}>
            {t('onboarding.readRules')}
          </Link>
          {' · '}
          <Link href="/swipe/terms-of-use" target="_blank" className={adult.inlineLink}>
            {t('legal.terms')}
          </Link>
          {' · '}
          <Link href="/swipe/privacy-policy" target="_blank" className={adult.inlineLink}>
            {t('legal.privacy')}
          </Link>
        </p>
        <SubmitButton pendingLabel={t('onboarding.submitting')}>
          {t('onboarding.submit')}
        </SubmitButton>
      </ActionForm>
      {/* Nobody has to accept anything to report. */}
      <p className={adult.muted}>
        {t.rich('onboarding.reportWithout', {
          link: (chunks) => (
            <Link href="/swipe/takedown" className={adult.inlineLink}>
              {chunks}
            </Link>
          ),
          email: (chunks) => (
            <a href={`mailto:${CONTACT_EMAIL}`} className={adult.inlineLink}>
              {chunks}
            </a>
          ),
        })}
      </p>
    </Page>
  );
}
