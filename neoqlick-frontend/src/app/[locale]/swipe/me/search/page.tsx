import { getTranslations } from 'next-intl/server';
import { ActionForm, FormCheckbox, FormInput } from '@/components/app/ActionForm';
import { ChipGroup } from '@/components/app/ChipGroup';
import { LeaveGuard } from '@/components/app/LeaveGuard';
import styles from '@/components/app/MeSections.module.css';
import swipeStyles from '@/components/swipe/SwipeMe.module.css';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { accountUrl } from '@/lib/account-links';
import { MAX_AGE_FILTER, MIN_AGE_FILTER, SWIPE_GENDERS } from '@/lib/api/swipe';
import { searchSectionAction } from '../../actions';
import { loadSwipeMe, SwipeMeFrame, swipeMeMetadata } from '../shell';

export const generateMetadata = ({ params }: { params: Promise<{ locale: string }> }) =>
  swipeMeMetadata(params, 'search');

/** What I look for: who I see, their ages and "only my country". */
export default async function SwipeMeSearchPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const context = await loadSwipeMe(params, 'search');
  if (!context.ok) return context.gate;
  const { locale, status } = context;
  const profile = status.profile;
  const t = await getTranslations({ locale, namespace: 'Swipe.me' });
  const tg = await getTranslations({ locale, namespace: 'Swipe.genders' });

  return (
    <SwipeMeFrame locale={locale} section="search">
      <section className={styles.panel} aria-labelledby="swipe-me-search">
        <h2 id="swipe-me-search" className={styles.panelTitle}>
          {t('search.title')}
        </h2>
        <ActionForm action={searchSectionAction} className={styles.form}>
          <input type="hidden" name="locale" value={locale} />
          <LeaveGuard message={t('leave')} />
          <ChipGroup
            name="seeking"
            legend={t('search.seeking')}
            hint={t('search.seekingHint')}
            options={SWIPE_GENDERS.map((value) => ({ value, label: tg(value) }))}
            defaultValues={profile.seeking}
            max={SWIPE_GENDERS.length}
            counterText={t('search.seekingCount')}
          />
          <fieldset className={swipeStyles.ages}>
            <legend>{t('search.ages')}</legend>
            <div className={swipeStyles.ageRange}>
              <FormInput
                name="ageMin"
                type="number"
                inputMode="numeric"
                label={t('search.ageMin')}
                min={MIN_AGE_FILTER}
                max={MAX_AGE_FILTER}
                defaultValue={String(profile.ageMin)}
              />
              <FormInput
                name="ageMax"
                type="number"
                inputMode="numeric"
                label={t('search.ageMax')}
                min={MIN_AGE_FILTER}
                max={MAX_AGE_FILTER}
                defaultValue={String(profile.ageMax)}
              />
            </div>
            <p className={styles.hint}>{t('search.agesHint')}</p>
          </fieldset>
          <FormCheckbox
            name="sameCountry"
            label={t('search.sameCountry')}
            hint={
              profile.country ? (
                t('search.sameCountryHint')
              ) : (
                <>
                  {t('search.needCountry')}{' '}
                  <a href={accountUrl(locale, '/profile')}>{t('shared.link')}</a>
                </>
              )
            }
            defaultChecked={profile.sameCountry}
          />
          <SubmitButton pendingLabel={t('save.saving')}>{t('save.button')}</SubmitButton>
        </ActionForm>
      </section>
    </SwipeMeFrame>
  );
}
