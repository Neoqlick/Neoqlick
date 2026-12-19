import { getTranslations } from 'next-intl/server';
import { ActionForm, FormCheckbox, FormSelect, FormTextarea } from '@/components/app/ActionForm';
import adult from '@/components/adult/adult.module.css';
import me from '@/components/app/MeSections.module.css';
import card from '@/components/cruising/CruisingCard.module.css';
import styles from '@/components/cruising/CruisingProfile.module.css';
import { ChipGroup } from '@/components/app/ChipGroup';
import { LeaveGuard } from '@/components/app/LeaveGuard';
import { MemberContributions } from '@/components/cruising/MemberContributions';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { CRUISING_LOCALES } from '@/i18n/routing';
import { accountUrl } from '@/lib/account-links';
import { getAccountProfile } from '@/lib/api/auth';
import { countryName, LIMITS, LOOKING_FOR } from '@/lib/cruising';
import { LOCALE_NAMES } from '@/lib/locales';
import { profileAction } from '../../actions';
import { accountLanguageAction, reopenTourAction } from '../../onboarding-actions';
import { loadMe, MeFrame, meMetadata } from '../shell';

export const generateMetadata = ({ params }: { params: Promise<{ locale: string }> }) =>
  meMetadata(params, 'profile');

/**
 * My profile: the bio, what I look for, whether my age shows, the language and the tour. The
 * username, country, age and gender are the account's: shown here with the link to change them.
 */
export default async function CruisingMeProfilePage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const context = await loadMe(params, 'profile');
  if (!context.ok) return context.gate;
  const { locale, status } = context;
  const t = await getTranslations({ locale, namespace: 'Cruising.me' });
  const tl = await getTranslations({ locale, namespace: 'Cruising.lookingFor' });
  const tg = await getTranslations({ locale, namespace: 'AccountSite.profile.genders' });
  const profile = status.profile;
  const panel = `${card.card} ${card.panel}`;
  // The account's facts, read-only here; without them (an error) the rows say nothing wrong.
  const account = await getAccountProfile().catch(() => null);
  const none = t('shared.none');
  // The account is the one source of the username and the country; Cruising's copy only stands in
  // when the account cannot be read (the API gives no profile at all to a member without a name).
  const username = account?.username ?? profile?.nickname ?? null;
  const country = account ? account.country : (profile?.country ?? null);
  const age = account?.birthYear ? new Date().getUTCFullYear() - account.birthYear : null;

  return (
    <MeFrame
      locale={locale}
      status={status}
      section="profile"
      title={t('sections.profile')}
      lead={t(profile ? 'sectionLeads.profile' : 'sectionLeads.profileNoName')}
    >
      <section className={panel} aria-labelledby="me-details">
        <h2 id="me-details" className={card.title}>
          {t('detailsTitle')}
        </h2>
        <ActionForm action={profileAction.bind(null, locale)} className={adult.form}>
          <LeaveGuard message={t('leave')} />
          <FormTextarea
            id="me-bio"
            name="bio"
            label={t('bio')}
            hint={t('bioHint')}
            optionalLabel={t('optional')}
            rows={3}
            maxLength={LIMITS.bio}
            defaultValue={profile?.bio ?? ''}
          />
          <ChipGroup
            name="lookingFor"
            legend={t('lookingFor')}
            options={LOOKING_FOR.map((value) => ({ value, label: tl(value) }))}
            defaultValues={[...(profile?.lookingFor ?? [])]}
            max={LOOKING_FOR.length}
            counterText={t.raw('lookingForCount')}
          />
          <FormCheckbox
            id="me-show-age"
            name="showAge"
            label={t('showAge')}
            hint={t('showAgeHint')}
            defaultChecked={profile?.showAge ?? true}
          />
          <SubmitButton pendingLabel={t('saving')}>{t('save')}</SubmitButton>
        </ActionForm>
      </section>

      <section className={panel} aria-labelledby="me-shared">
        <h2 id="me-shared" className={card.title}>
          {t('shared.title')}
        </h2>
        <p className={styles.muted}>{t('shared.lead')}</p>
        <dl className={me.shared}>
          <div>
            <dt>{t('shared.username')}</dt>
            <dd>{username ?? none}</dd>
          </div>
          <div>
            <dt>{t('shared.country')}</dt>
            <dd>{country ? countryName(country, locale) : none}</dd>
          </div>
          {account ? (
            <>
              <div>
                <dt>{t('shared.age')}</dt>
                <dd>{age ? t('shared.years', { age }) : none}</dd>
              </div>
              <div>
                <dt>{t('shared.gender')}</dt>
                <dd>{account.gender ? tg(account.gender) : none}</dd>
              </div>
            </>
          ) : null}
        </dl>
        <p>
          <a href={accountUrl(locale, '/profile')} className={styles.link}>
            {t('shared.link')} →
          </a>
        </p>
      </section>

      {profile ? (
        <div className={panel}>
          <MemberContributions
            locale={locale}
            badges={profile.badges}
            contributions={profile.contributions}
            title={t('contributions')}
            own
          />
        </div>
      ) : null}

      <section className={panel} aria-labelledby="me-language">
        <h2 id="me-language" className={card.title}>
          {t('languageTitle')}
        </h2>
        <p className={styles.muted}>{t('languageLead')}</p>
        <ActionForm action={accountLanguageAction.bind(null, locale)} className={adult.form}>
          <LeaveGuard message={t('leave')} />
          <FormSelect
            id="me-language-select"
            name="language"
            label={t('languageLabel')}
            options={CRUISING_LOCALES.map((value) => ({ value, label: LOCALE_NAMES[value] }))}
            defaultValue={status.locale ?? locale}
          />
          <SubmitButton variant="secondary" pendingLabel={t('saving')}>
            {t('save')}
          </SubmitButton>
        </ActionForm>
      </section>

      <section className={panel} aria-labelledby="me-tour">
        <h2 id="me-tour" className={card.title}>
          {t('tourTitle')}
        </h2>
        <p className={styles.muted}>{t('tourLead')}</p>
        {/* It leaves for the map: with unsaved changes above, the guards ask first. */}
        <ActionForm action={reopenTourAction.bind(null, locale)} leavesPage>
          <SubmitButton variant="secondary" size="sm" pendingLabel={t('saving')}>
            {t('tourReopen')}
          </SubmitButton>
        </ActionForm>
      </section>
    </MeFrame>
  );
}
