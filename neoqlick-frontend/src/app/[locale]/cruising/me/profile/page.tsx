import { getTranslations } from 'next-intl/server';
import {
  ActionForm,
  FormCheckbox,
  FormCheckboxGroup,
  FormSelect,
  FormTextarea,
} from '@/components/app/ActionForm';
import adult from '@/components/adult/adult.module.css';
import card from '@/components/cruising/CruisingCard.module.css';
import styles from '@/components/cruising/CruisingProfile.module.css';
import { MemberContributions } from '@/components/cruising/MemberContributions';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { CRUISING_LOCALES } from '@/i18n/routing';
import { accountUrl } from '@/lib/account-links';
import { LIMITS, LOOKING_FOR } from '@/lib/cruising';
import { LOCALE_NAMES } from '@/lib/locales';
import { countryOptions } from '@/lib/videochat-options';
import { profileAction } from '../../actions';
import { accountLanguageAction, reopenTourAction } from '../../onboarding-actions';
import { loadMe, MeFrame, meMetadata } from '../shell';

export const generateMetadata = ({ params }: { params: Promise<{ locale: string }> }) =>
  meMetadata(params, 'profile');

/** My profile: bio, country, what I look for, my age's visibility, the language and the tour. */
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
  const profile = status.profile;
  const panel = `${card.card} ${card.panel}`;
  // As the people in Cruising see it: sent only when changed here.
  const country = profile?.country ?? null;

  return (
    <MeFrame
      locale={locale}
      status={status}
      section="profile"
      title={t('sections.profile')}
      lead={t('sectionLeads.profile')}
    >
      <section className={panel} aria-labelledby="me-details">
        <h2 id="me-details" className={card.title}>
          {t('detailsTitle')}
        </h2>
        <ActionForm action={profileAction.bind(null, locale)} className={adult.form}>
          {profile?.nickname ? (
            // The name is the account's username (architecture 5.5): changed there.
            <p className={styles.yourName}>
              {t.rich('yourName', {
                nickname: profile.nickname,
                link: (chunks) => <a href={accountUrl(locale, '/profile')}>{chunks}</a>,
              })}
            </p>
          ) : null}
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
          <input type="hidden" name="countryWas" value={country ?? ''} />
          <FormSelect
            id="me-country"
            name="country"
            label={t('country')}
            optionalLabel={t('optional')}
            hint={t('countryShared')}
            placeholder={t('countryNone')}
            options={countryOptions(locale)}
            defaultValue={country ?? ''}
          />
          <FormCheckboxGroup
            name="lookingFor"
            idPrefix="me-looking"
            legend={t('lookingFor')}
            options={LOOKING_FOR.map((value) => ({ value, label: tl(value) }))}
            defaultValues={profile?.lookingFor ?? []}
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
          <FormSelect
            id="me-language-select"
            name="language"
            label={t('languageLabel')}
            options={CRUISING_LOCALES.map((value) => ({ value, label: LOCALE_NAMES[value] }))}
            defaultValue={status.locale ?? locale}
          />
          <SubmitButton variant="outline" pendingLabel={t('saving')}>
            {t('save')}
          </SubmitButton>
        </ActionForm>
      </section>

      <section className={panel} aria-labelledby="me-tour">
        <h2 id="me-tour" className={card.title}>
          {t('tourTitle')}
        </h2>
        <p className={styles.muted}>{t('tourLead')}</p>
        <ActionForm action={reopenTourAction.bind(null, locale)}>
          <SubmitButton variant="outline" size="sm" pendingLabel={t('saving')}>
            {t('tourReopen')}
          </SubmitButton>
        </ActionForm>
      </section>
    </MeFrame>
  );
}
