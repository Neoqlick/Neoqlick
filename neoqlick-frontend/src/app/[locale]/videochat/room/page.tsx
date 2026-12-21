import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { getTranslations } from 'next-intl/server';
import { ActionForm, FormCheckbox, FormTextarea } from '@/components/app/ActionForm';
import { VideochatRoom } from '@/components/videochat/VideochatRoom';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { Link } from '@/i18n/navigation';
import { resolveCruisingLocale } from '@/i18n/locale';
import { getAdultReasonText } from '@/lib/adult-reason';
import { getVideochatStatus } from '@/lib/api/videochat';
import { requireUser } from '@/lib/auth/session';
import { env } from '@/lib/env';
import { appSocketPath } from '@/lib/app-socket';
import { isShellHost } from '@/lib/hosts';
import { videochatMeHref } from '@/lib/videochat-me';
import { VIDEOCHAT_TERMS_VERSION } from '@/lib/videochat-terms';
import adult from '@/components/adult/adult.module.css';
import { appealAction, onboardAction, ticketAction } from './actions';
import { Page } from '@/components/ui/Page';

/** Behind the account: nothing here for search engines. */
export const metadata: Metadata = { robots: { index: false, follow: false } };

type PageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ call?: string | string[]; group?: string | string[] }>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The signaling WebSocket as this browser opens it: VIDEOCHAT_WS_URL when set, else
 * wss://<this host>/ws in production (Nginx → API), else the local API. On the app host the
 * path has the app's name (`appSocketPath`).
 */
async function websocketUrl(): Promise<string> {
  if (env.VIDEOCHAT_WS_URL) return env.VIDEOCHAT_WS_URL;
  if (!env.isProduction) return 'ws://localhost:4000/v1/videochat/ws';
  const host = (await headers()).get('host');
  return `wss://${host}${appSocketPath('videochat', !isShellHost(host))}`;
}

export default async function VideochatRoomPage({ params, searchParams }: PageProps) {
  const locale = resolveCruisingLocale((await params).locale);
  await requireUser(locale, `/${locale}/videochat/room`);
  const { call, group } = await searchParams;
  const callContactId = typeof call === 'string' && UUID.test(call) ? call : undefined;
  const groupContactId = typeof group === 'string' && UUID.test(group) ? group : undefined;
  const t = await getTranslations({ locale, namespace: 'Videochat' });
  const tc = await getTranslations({ locale, namespace: 'Common' });
  const status = await getVideochatStatus();

  if (status.suspended) {
    const suspension = status.suspension;
    const reasonText = await getAdultReasonText(locale);
    const appeal = suspension?.appeal;
    const date = (iso: string) =>
      new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeStyle: 'short' }).format(
        new Date(iso),
      );
    return (
      <Page as="section" width="card" className={`${adult.panel} ${adult.suspension}`}>
        <h1 className={adult.pageTitle}>{t('suspended.title')}</h1>
        <p>{t('suspended.body')}</p>
        <dl>
          <dt>{t('suspended.reason')}</dt>
          <dd>{suspension?.reason ? reasonText(suspension.reason) : t('suspended.noReason')}</dd>
          <dt>{t('suspended.until')}</dt>
          <dd>{suspension?.until ? date(suspension.until) : t('suspended.untilReviewed')}</dd>
        </dl>
        {appeal ? (
          <>
            <h2 className={adult.sectionTitle}>{t('suspended.appealTitle')}</h2>
            <p>{t(`suspended.appealStatus.${appeal.status}`)}</p>
            {appeal.response ? <p className={adult.answer}>{appeal.response}</p> : null}
          </>
        ) : (
          <>
            <h2 className={adult.sectionTitle}>{t('suspended.appealTitle')}</h2>
            <p className={adult.muted}>{t('suspended.appealLead')}</p>
            <ActionForm action={appealAction} className={adult.form}>
              <input type="hidden" name="locale" value={locale} />
              <FormTextarea
                name="message"
                label={t('suspended.appealLabel')}
                rows={5}
                minLength={10}
                maxLength={2000}
                required
              />
              <SubmitButton pendingLabel={t('suspended.appealSending')}>
                {t('suspended.appealSubmit')}
              </SubmitButton>
            </ActionForm>
          </>
        )}
      </Page>
    );
  }

  if (!status.onboarded) {
    return (
      <Page as="section" width="card" className={adult.panel}>
        <h1 className={adult.pageTitle}>{t('onboarding.title')}</h1>
        <p className={adult.muted}>
          {t(status.profile ? 'onboarding.leadAgain' : 'onboarding.lead')}
        </p>
        <div className={adult.warning} role="note">
          <strong>{t('landing.warningTitle')}.</strong> {t('landing.warning')}
        </div>
        <ActionForm action={onboardAction} className={adult.form}>
          <input type="hidden" name="locale" value={locale} />
          <input type="hidden" name="termsVersion" value={VIDEOCHAT_TERMS_VERSION} />
          {/* Before accepting: a new member shows the name; who is in keeps it hidden or shown. */}
          <p>
            {t.rich(
              status.profile && status.profile.nickname === null
                ? 'onboarding.usernameHidden'
                : 'onboarding.usernameShown',
              {
                link: (chunks) => (
                  <Link
                    href={videochatMeHref('privacy')}
                    prefetch={false}
                    target="_blank"
                    className={adult.inlineLink}
                  >
                    {chunks}
                  </Link>
                ),
              },
            )}
          </p>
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
            <Link href="/videochat/rules" target="_blank" className={adult.inlineLink}>
              {t('onboarding.readRules')}
            </Link>
          </p>
          <SubmitButton pendingLabel={t('onboarding.submitting')}>
            {t('onboarding.submit')}
          </SubmitButton>
        </ActionForm>
      </Page>
    );
  }

  if (!status.allowed) {
    return (
      <Page as="section" width="card" className={adult.panel}>
        <h1 className={adult.pageTitle}>{t('ageVerification.title')}</h1>
        <p>{t('ageVerification.body')}</p>
      </Page>
    );
  }

  return (
    <VideochatRoom
      wsUrl={await websocketUrl()}
      getTicketAction={ticketAction}
      locale={locale}
      myInterests={status.profile?.interests ?? []}
      callContactId={callContactId}
      groupContactId={groupContactId}
    />
  );
}
