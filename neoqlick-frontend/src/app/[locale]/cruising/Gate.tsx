import { getTranslations } from 'next-intl/server';
import { ActionForm, FormCheckbox } from '@/components/app/ActionForm';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { Link } from '@/i18n/navigation';
import type { AppLocale } from '@/i18n/routing';
import type { CruisingStatus } from '@/lib/api/cruising';
import { getMyTimer } from '@/lib/api/cruising-safety';
import { RunningTimer } from '@/components/cruising/TimerPanel';
import { formatDateTime } from '@/lib/format';
import adult from '@/components/adult/adult.module.css';
import { onboardAction } from './actions';

/**
 * What a signed-in person sees before proposing or reviewing: the suspension, or the entry step
 * (the rules and the consent to special category data). Null when they may go on.
 * `inline` is for a page that already has its own title (a spot's reviews).
 */
export async function CruisingGate({
  locale,
  status,
  inline = false,
}: {
  locale: AppLocale;
  status: CruisingStatus;
  inline?: boolean;
}) {
  const t = await getTranslations({ locale, namespace: 'Cruising' });
  const Heading = inline ? 'h2' : 'h1';
  const panel = inline ? adult.suspension : adult.panel;
  if (status.allowed && !status.suspended) return null;
  // New terms or a suspension never keep someone from saying they are fine: otherwise their
  // trusted contact would get a false alarm (a person who never entered has no timer).
  const timer = await getMyTimer().catch(() => null);
  const tt = await getTranslations({ locale, namespace: 'CruisingSafety.timer' });
  const running = timer ? (
    <section id={inline ? undefined : 'timer'} className={panel}>
      <h2 className={adult.sectionTitle}>{tt('title')}</h2>
      <RunningTimer
        locale={locale}
        timer={timer}
        idPrefix={inline ? 'gate-inline-timer' : 'gate-timer'}
      />
    </section>
  ) : null;
  if (status.suspended) {
    const until = status.suspension?.until;
    const suspended = (
      <section className={panel}>
        <Heading className={inline ? adult.sectionTitle : adult.pageTitle}>
          {t('suspended.title')}
        </Heading>
        <p>{t('suspended.body')}</p>
        <dl>
          <dt>{t('suspended.reason')}</dt>
          <dd>{status.suspension?.reason ?? t('suspended.noReason')}</dd>
          <dt>{t('suspended.until')}</dt>
          <dd>{until ? formatDateTime(until, locale) : t('suspended.untilReviewed')}</dd>
        </dl>
      </section>
    );
    return (
      <>
        {running}
        {suspended}
      </>
    );
  }
  const entry = (
    <section className={panel}>
      <Heading className={inline ? adult.sectionTitle : adult.pageTitle}>
        {t('onboarding.title')}
      </Heading>
      <p className={adult.muted}>
        {status.onboarded ? t('onboarding.leadAgain') : t('onboarding.lead')}
      </p>
      <div className={adult.warning} role="note">
        <strong>{t('landing.warningTitle')}.</strong> {t('landing.warning')}
      </div>
      <ActionForm action={onboardAction} className={adult.form}>
        <input type="hidden" name="locale" value={locale} />
        <input type="hidden" name="termsVersion" value={status.termsVersion} />
        <FormCheckbox name="acceptTerms" label={t('onboarding.accept')} required />
        <FormCheckbox
          name="consentSpecialData"
          label={t('onboarding.consent')}
          hint={t('onboarding.consentHint')}
          required
        />
        <p>
          <Link href="/cruising/rules" target="_blank" className={adult.inlineLink}>
            {t('onboarding.readRules')}
          </Link>
          {' · '}
          <Link href="/cruising/terms-of-use" target="_blank" className={adult.inlineLink}>
            {t('legal.terms')}
          </Link>
          {' · '}
          <Link href="/cruising/privacy-policy" target="_blank" className={adult.inlineLink}>
            {t('legal.privacy')}
          </Link>
        </p>
        <SubmitButton block pendingLabel={t('onboarding.submitting')}>
          {t('onboarding.submit')}
        </SubmitButton>
      </ActionForm>
    </section>
  );
  return (
    <>
      {running}
      {entry}
    </>
  );
}
