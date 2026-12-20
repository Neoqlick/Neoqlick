import { getTranslations } from 'next-intl/server';
import { getAdultReasonText } from '@/lib/adult-reason';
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
import { Page } from '@/components/ui/Page';
import type { ReactNode } from 'react';

/** A gate's panel: the page's one centred card, or (inline) a block of a page that has its own. */
function GatePanel({
  inline,
  id,
  children,
}: {
  inline: boolean;
  id?: string;
  children: ReactNode;
}) {
  if (inline) {
    return (
      <section id={id} className={adult.suspension}>
        {children}
      </section>
    );
  }
  return (
    <Page as="section" width="card" id={id} className={adult.panel}>
      {children}
    </Page>
  );
}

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
  if (status.allowed && !status.suspended) return null;
  // New terms or a suspension never keep someone from saying they are fine: otherwise their
  // trusted contact would get a false alarm (a person who never entered has no timer).
  const timer = await getMyTimer().catch(() => null);
  const tt = await getTranslations({ locale, namespace: 'CruisingSafety.timer' });
  const tc = await getTranslations({ locale, namespace: 'Common' });
  const running = timer ? (
    <GatePanel inline={inline} id={inline ? undefined : 'timer'}>
      <h2 className={adult.sectionTitle}>{tt('title')}</h2>
      <RunningTimer
        locale={locale}
        timer={timer}
        idPrefix={inline ? 'gate-inline-timer' : 'gate-timer'}
      />
    </GatePanel>
  ) : null;
  if (status.suspended) {
    const reasonText = await getAdultReasonText(locale);
    const until = status.suspension?.until;
    const suspended = (
      <GatePanel inline={inline}>
        <Heading className={inline ? adult.sectionTitle : adult.pageTitle}>
          {t('suspended.title')}
        </Heading>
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
      </GatePanel>
    );
    return (
      <>
        {running}
        {suspended}
      </>
    );
  }
  const entry = (
    <GatePanel inline={inline}>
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
          hint={t('onboarding.consentWithdraw')}
          details={t('onboarding.consentHint')}
          detailsLabel={tc('moreInfo')}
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
        <SubmitButton pendingLabel={t('onboarding.submitting')}>
          {t('onboarding.submit')}
        </SubmitButton>
      </ActionForm>
    </GatePanel>
  );
  return (
    <>
      {running}
      {entry}
    </>
  );
}
