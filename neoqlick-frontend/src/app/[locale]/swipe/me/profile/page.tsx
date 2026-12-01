import { getTranslations } from 'next-intl/server';
import { ActionForm, FormTextarea } from '@/components/app/ActionForm';
import { ChipGroup } from '@/components/app/ChipGroup';
import { LeaveGuard } from '@/components/app/LeaveGuard';
import styles from '@/components/app/MeSections.module.css';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { accountUrl } from '@/lib/account-links';
import { getSwipeCard } from '@/lib/api/swipe';
import { countryName } from '@/lib/cruising';
import { INTERESTS, MAX_INTERESTS } from '@/lib/videochat-interests';
import { profileSectionAction } from '../../actions';
import { loadSwipeMe, SwipeMeFrame, swipeMeMetadata } from '../shell';

export const generateMetadata = ({ params }: { params: Promise<{ locale: string }> }) =>
  swipeMeMetadata(params, 'profile');

/** Edit profile: the sentence and the interests; the account's facts are shown, not edited. */
export default async function SwipeMeProfilePage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const context = await loadSwipeMe(params, 'profile');
  if (!context.ok) return context.gate;
  const { locale, status } = context;
  const profile = status.profile;
  const t = await getTranslations({ locale, namespace: 'Swipe.me' });
  const ti = await getTranslations({ locale, namespace: 'Videochat.interests' });
  const tg = await getTranslations({ locale, namespace: 'Swipe.genders' });
  // The age is on the card only: when the card cannot be read the row is left out, and "not
  // given" is kept for a card that has no age.
  const card = await getSwipeCard().catch(() => null);
  const none = t('shared.none');

  return (
    <SwipeMeFrame locale={locale} section="profile">
      <section className={styles.panel} aria-labelledby="swipe-me-details">
        <h2 id="swipe-me-details" className={styles.panelTitle}>
          {t('profile.title')}
        </h2>
        <ActionForm action={profileSectionAction} className={styles.form}>
          <input type="hidden" name="locale" value={locale} />
          <LeaveGuard message={t('leave')} />
          <FormTextarea
            id="swipe-bio"
            name="bio"
            label={t('profile.bio')}
            hint={t('profile.bioHint')}
            defaultValue={profile.bio ?? ''}
            maxLength={160}
            rows={3}
          />
          <div id="swipe-interests">
            <ChipGroup
              name="interests"
              legend={t('profile.interests')}
              options={INTERESTS.map((value) => ({ value, label: ti(value) }))}
              defaultValues={profile.interests}
              max={MAX_INTERESTS}
              counterText={t('profile.interestsCount')}
            />
          </div>
          <SubmitButton pendingLabel={t('save.saving')}>{t('save.button')}</SubmitButton>
        </ActionForm>
      </section>

      <section className={styles.panel} aria-labelledby="swipe-me-shared">
        <h2 id="swipe-me-shared" className={styles.panelTitle}>
          {t('shared.title')}
        </h2>
        <p className={styles.muted}>{t('shared.lead')}</p>
        <dl className={styles.shared}>
          <div>
            <dt>{t('shared.username')}</dt>
            <dd>{profile.nickname ?? none}</dd>
          </div>
          {card ? (
            <div>
              <dt>{t('shared.age')}</dt>
              <dd>{card.age ? t('shared.years', { age: card.age }) : none}</dd>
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
    </SwipeMeFrame>
  );
}
