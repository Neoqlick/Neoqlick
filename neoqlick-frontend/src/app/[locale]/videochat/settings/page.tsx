import { PageHeader } from '@/components/ui/PageHeader';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import {
  ActionForm,
  FormCheckbox,
  FormCheckboxGroup,
  FormSelect,
} from '@/components/app/ActionForm';
import { WeekStats } from '@/components/app/WeekStats';
import { AdultBlocksList } from '@/components/adult/AdultBlocksList';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import { PhotoUpload } from '@/components/swipe/PhotoUpload';
import swipeStyles from '@/components/swipe/Swipe.module.css';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { InstallApp } from '@/components/videochat/InstallApp';
import { PushToggle } from '@/components/videochat/PushToggle';
import { Link } from '@/i18n/navigation';
import { resolveLocale } from '@/i18n/locale';
import {
  GENDERS,
  getVideochatStatus,
  getVideochatWeekStats,
  INTERESTS,
  MAX_INTERESTS,
} from '@/lib/api/videochat';
import { ADULT_INTERESTS } from '@/lib/videochat-interests';
import { listAdultBlocks } from '@/lib/api/adult';
import { accountUrl } from '@/lib/account-links';
import { getAccountProfile } from '@/lib/api/auth';
import { requireUser } from '@/lib/auth/session';
import { formatDate } from '@/lib/format';
import { countryOptions, languageOptions } from '@/lib/videochat-options';
import adult from '@/components/adult/adult.module.css';
import styles from '../videochat.module.css';
import { settingsAction, unblockAction, uploadVerificationAction } from './actions';
import { appPath } from '@/lib/webapp-request';
import { AccountSettingsLink } from '@/components/account/AccountSettingsLink';

/** Behind the account: nothing here for search engines. */
export const metadata: Metadata = { robots: { index: false, follow: false } };

type PageProps = { params: Promise<{ locale: string }> };

/** Public profile and matching filters (architecture 4.7). All free. */
export default async function VideochatSettingsPage({ params }: PageProps) {
  const locale = resolveLocale((await params).locale);
  const user = await requireUser(locale, `/${locale}/videochat/settings`);
  const t = await getTranslations({ locale, namespace: 'Videochat.settings' });
  const tg = await getTranslations({ locale, namespace: 'Videochat.genders' });
  const tp = await getTranslations({ locale, namespace: 'Videochat.push' });
  const ti = await getTranslations({ locale, namespace: 'Videochat.interests' });
  const status = await getVideochatStatus();
  // Gender and country are the account's: shown from it, sent only when changed here.
  const account = await getAccountProfile().catch(() => null);
  if (!status.profile) redirect(await appPath(`/${locale}/videochat/room`, locale));
  const profile = status.profile;
  const accountGender = account ? account.gender : profile.gender;
  const accountCountry = account ? account.country : profile.country;
  const genders = GENDERS.map((value) => ({ value, label: tg(value) }));
  const tv = await getTranslations({ locale, namespace: 'Videochat' });
  const verification = status.verification;
  const tb = await getTranslations({ locale, namespace: 'Videochat.blocks' });
  const stats = await getVideochatWeekStats().catch(() => null);
  const blocks = await listAdultBlocks('VIDEOCHAT').catch(() => []);

  return (
    <>
      <PageHeader className={adult.panelHeader} title={t('title')} />
      <section className={adult.panel}>
        {stats ? (
          <div className={styles.subsection}>
            <WeekStats
              title={tv('stats.title')}
              lead={tv('stats.lead')}
              locale={locale}
              previousLabel={(count) => tv('stats.previous', { count })}
              items={(['chats', 'likes', 'contacts'] as const).map((key) => ({
                label: tv(`stats.${key}`),
                value: stats.week[key],
                previous: stats.previousWeek[key],
              }))}
            />
          </div>
        ) : null}
        <p className={adult.muted}>{t('lead')}</p>
        <ActionForm action={settingsAction} className={adult.form}>
          <input type="hidden" name="locale" value={locale} />
          <p>
            {t.rich('account', {
              username: user.username ?? '',
              link: (chunks) => <a href={accountUrl(locale, '/profile')}>{chunks}</a>,
            })}
          </p>
          <FormCheckbox
            name="showName"
            label={t('showName')}
            hint={t('showNameHint')}
            defaultChecked={profile.nickname !== null}
          />
          <p className={adult.hint}>{t('sharedNote')}</p>
          <input type="hidden" name="genderWas" value={accountGender ?? ''} />
          <input type="hidden" name="countryWas" value={accountCountry ?? ''} />
          <FormSelect
            name="gender"
            label={t('gender')}
            placeholder={t('genderNone')}
            options={genders}
            defaultValue={accountGender ?? ''}
          />
          <FormCheckboxGroup
            name="seeking"
            legend={t('seeking')}
            options={genders}
            defaultValues={profile.seeking}
            className={adult.fieldset}
          />
          <p className={adult.hint}>{t('seekingHint')}</p>
          <FormSelect
            name="country"
            label={t('country')}
            placeholder={t('notSaid')}
            options={countryOptions(locale)}
            defaultValue={accountCountry ?? ''}
          />
          <FormCheckbox
            name="sameCountryOnly"
            label={t('sameCountryOnly')}
            defaultChecked={profile.sameCountryOnly}
          />
          <FormSelect
            name="language"
            label={t('language')}
            placeholder={t('notSaid')}
            options={languageOptions(locale)}
            defaultValue={profile.language ?? ''}
          />
          <FormCheckbox
            name="sameLanguageOnly"
            label={t('sameLanguageOnly')}
            defaultChecked={profile.sameLanguageOnly}
          />
          <p className={adult.hint}>{t('filtersHint')}</p>
          <FormCheckboxGroup
            name="interests"
            legend={t('interests')}
            options={INTERESTS.filter((value) => !ADULT_INTERESTS.includes(value)).map((value) => ({
              value,
              label: ti(value),
            }))}
            defaultValues={profile.interests}
            className={`${adult.fieldset} ${adult.interests}`}
          />
          <p className={adult.hint}>{t('interestsHint', { max: MAX_INTERESTS })}</p>
          <FormCheckboxGroup
            name="adultInterests"
            legend={t('adultInterests')}
            options={ADULT_INTERESTS.map((value) => ({ value, label: ti(value) }))}
            defaultValues={profile.interests}
            className={`${adult.fieldset} ${adult.interests}`}
          />
          <p className={adult.hint}>{t('adultInterestsHint', { max: MAX_INTERESTS })}</p>
          <SubmitButton pendingLabel={t('saving')}>{t('save')}</SubmitButton>
        </ActionForm>
        <section className={styles.subsection} aria-labelledby="videochat-verification">
          <h2 id="videochat-verification" className={adult.sectionTitle}>
            {tv('verification.title')}
            {verification.status === 'APPROVED' ? <VerifiedBadge label={tv('verified')} /> : null}
          </h2>
          <p>{tv(`verification.status.${verification.status}`)}</p>
          <p className={adult.muted}>{tv('verification.shared')}</p>
          {verification.note && verification.status === 'REJECTED' ? (
            <p className={adult.muted}>{verification.note}</p>
          ) : null}
          {verification.status === 'PENDING' ? (
            // oxlint-disable-next-line nextjs/no-img-element -- private image through the BFF route
            <img
              src={`/${locale}/videochat/verification-photo`}
              alt={tv('verification.alt')}
              className={swipeStyles.preview}
            />
          ) : null}
          {verification.status === 'NONE' || verification.status === 'REJECTED' ? (
            (user.username ?? profile.nickname) ? (
              <>
                <p className={adult.muted}>
                  {tv('verification.lead', { nickname: user.username ?? profile.nickname ?? '' })}
                </p>
                <PhotoUpload
                  action={uploadVerificationAction.bind(null, locale)}
                  label={tv('verification.pick')}
                  consentLabel={tv('verification.consent')}
                  submitLabel={tv('verification.send')}
                />
              </>
            ) : (
              <p className={adult.muted}>
                {tv.rich('verification.nicknameFirst', {
                  link: (chunks) => <a href={accountUrl(locale, '/profile')}>{chunks}</a>,
                })}
              </p>
            )
          ) : null}
        </section>
        <section className={styles.subsection} aria-labelledby="videochat-blocks">
          <h2 id="videochat-blocks" className={adult.sectionTitle}>
            {tb('title')}
          </h2>
          {blocks.length === 0 ? (
            <p className={adult.muted}>{tb('empty')}</p>
          ) : (
            <>
              <p className={adult.muted}>{tb('lead')}</p>
              <AdultBlocksList
                blocks={blocks}
                otherApp={tb('otherApp')}
                blockedOn={(date) => tb('blockedOn', { date })}
                blockedIn={(app, date) => tb('blockedOnIn', { app, date })}
                date={(iso) => formatDate(iso, locale)}
                action={(block) => (
                  <ActionForm action={unblockAction.bind(null, locale, block.ref)}>
                    <SubmitButton variant="ghost" size="sm" pendingLabel={tb('unblocking')}>
                      {tb('unblock')}
                    </SubmitButton>
                  </ActionForm>
                )}
              />
            </>
          )}
        </section>
        {status.pushPublicKey ? (
          <section className={styles.subsection} aria-labelledby="videochat-push">
            <h2 id="videochat-push" className={adult.sectionTitle}>
              {tp('title')}
            </h2>
            <p className={adult.muted}>{tp('lead')}</p>
            <PushToggle
              publicKey={status.pushPublicKey}
              locale={locale}
              peakAlerts={status.peakAlerts}
            />
          </section>
        ) : null}
        <InstallApp className={styles.subsection} />
        <p className={adult.backLink}>
          <Link href="/videochat/room" className={adult.inlineLink}>
            {t('backToRoom')}
          </Link>
        </p>
        <AccountSettingsLink locale={locale} />
      </section>
    </>
  );
}
