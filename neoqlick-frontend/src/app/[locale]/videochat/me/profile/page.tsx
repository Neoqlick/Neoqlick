import { getTranslations } from 'next-intl/server';
import { ActionForm, FormSelect } from '@/components/app/ActionForm';
import { ChipGroup } from '@/components/app/ChipGroup';
import { LeaveGuard } from '@/components/app/LeaveGuard';
import styles from '@/components/app/MeSections.module.css';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { accountUrl } from '@/lib/account-links';
import { getAccountProfile } from '@/lib/api/auth';
import { INTERESTS, MAX_INTERESTS, type Interest } from '@/lib/api/videochat';
import { ADULT_INTERESTS } from '@/lib/videochat-interests';
import { ageFromYear } from '@/lib/videochat-me';
import { countryName, languageOptions } from '@/lib/videochat-options';
import { profileSectionAction } from '../../me-actions';
import { loadVideochatMe, VideochatMeFrame, videochatMeMetadata } from '../shell';

type PageProps = { params: Promise<{ locale: string }> };

export const generateMetadata = ({ params }: PageProps) => videochatMeMetadata(params, 'profile');

/** Edit profile: the language and the interests; the account's facts are shown, not edited. */
export default async function VideochatMeProfilePage({ params }: PageProps) {
  const { locale, user, status } = await loadVideochatMe(params, 'profile');
  const profile = status.profile;
  const t = await getTranslations({ locale, namespace: 'Videochat.me' });
  const ti = await getTranslations({ locale, namespace: 'Videochat.interests' });
  const tg = await getTranslations({ locale, namespace: 'Videochat.genders' });
  // The age is the account's only: when it cannot be read the row is left out, and "not set" is
  // kept for an account that has no age.
  const account = await getAccountProfile().catch(() => null);
  const age = account ? ageFromYear(account.birthYear) : null;
  const none = t('shared.none');
  const option = (value: Interest) => ({ value, label: ti(value) });

  return (
    <VideochatMeFrame locale={locale} section="profile" accepted={status.onboarded}>
      <section className={styles.panel} aria-labelledby="videochat-me-details">
        <h2 id="videochat-me-details" className={styles.panelTitle}>
          {t('profile.title')}
        </h2>
        <ActionForm action={profileSectionAction} className={styles.form}>
          <input type="hidden" name="locale" value={locale} />
          <LeaveGuard message={t('leave')} />
          <FormSelect
            id="videochat-language"
            name="language"
            label={t('profile.language')}
            hint={t('profile.languageHint')}
            placeholder={t('profile.notSaid')}
            options={languageOptions(locale)}
            defaultValue={profile.language ?? ''}
          />
          <div id="videochat-interests">
            <ChipGroup
              name="interests"
              legend={t('profile.interests')}
              hint={t('profile.interestsHint')}
              options={INTERESTS.filter((value) => !ADULT_INTERESTS.includes(value)).map(option)}
              more={{
                title: t('profile.adultInterests'),
                hint: t('profile.adultInterestsHint'),
                options: ADULT_INTERESTS.map(option),
              }}
              defaultValues={profile.interests}
              max={MAX_INTERESTS}
              counterText={t.raw('profile.interestsCount')}
            />
          </div>
          <SubmitButton pendingLabel={t('save.saving')}>{t('save.button')}</SubmitButton>
        </ActionForm>
      </section>

      <section className={styles.panel} aria-labelledby="videochat-me-shared">
        <h2 id="videochat-me-shared" className={styles.panelTitle}>
          {t('shared.title')}
        </h2>
        <p className={styles.muted}>{t('shared.lead')}</p>
        <dl className={styles.shared}>
          <div>
            <dt>{t('shared.username')}</dt>
            <dd>{user.username ?? none}</dd>
          </div>
          {account ? (
            <div>
              <dt>{t('shared.age')}</dt>
              <dd>{age === null ? none : t('shared.years', { age })}</dd>
            </div>
          ) : null}
          <div>
            <dt>{t('shared.gender')}</dt>
            <dd>{profile.gender ? tg(profile.gender) : none}</dd>
          </div>
          <div>
            <dt>{t('shared.country')}</dt>
            <dd>{profile.country ? countryName(profile.country, locale) : none}</dd>
          </div>
        </dl>
        <p>
          <a href={accountUrl(locale, '/profile')}>{t('shared.link')} →</a>
        </p>
      </section>
    </VideochatMeFrame>
  );
}
