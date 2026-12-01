import { getTranslations } from 'next-intl/server';
import { ActionForm, FormCheckbox } from '@/components/app/ActionForm';
import { ChipGroup } from '@/components/app/ChipGroup';
import { LeaveGuard } from '@/components/app/LeaveGuard';
import styles from '@/components/swipe/SwipeMe.module.css';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { Link } from '@/i18n/navigation';
import { accountUrl } from '@/lib/account-links';
import { GENDERS } from '@/lib/api/videochat';
import { videochatMeHref } from '@/lib/videochat-me';
import { searchSectionAction } from '../../me-actions';
import { loadVideochatMe, VideochatMeFrame, videochatMeMetadata } from '../shell';

type PageProps = { params: Promise<{ locale: string }> };

export const generateMetadata = ({ params }: PageProps) => videochatMeMetadata(params, 'search');

/** What I look for: who, "only my country" and "only my language". */
export default async function VideochatMeSearchPage({ params }: PageProps) {
  const { locale, status } = await loadVideochatMe(params, 'search');
  const profile = status.profile;
  const t = await getTranslations({ locale, namespace: 'Videochat.me' });
  const tg = await getTranslations({ locale, namespace: 'Videochat.genders' });

  return (
    <VideochatMeFrame locale={locale} section="search">
      <section className={styles.panel} aria-labelledby="videochat-me-search">
        <h2 id="videochat-me-search" className={styles.panelTitle}>
          {t('search.title')}
        </h2>
        <p className={styles.muted}>{t('search.filtersHint')}</p>
        <ActionForm action={searchSectionAction} className={styles.form}>
          <input type="hidden" name="locale" value={locale} />
          <LeaveGuard message={t('leave')} />
          <ChipGroup
            name="seeking"
            legend={t('search.seeking')}
            hint={t('search.seekingHint')}
            options={GENDERS.map((value) => ({ value, label: tg(value) }))}
            defaultValues={profile.seeking}
            max={GENDERS.length}
            counterText={t.raw('search.seekingCount')}
          />
          <FormCheckbox
            className={styles.check}
            name="sameCountryOnly"
            label={t('search.sameCountryOnly')}
            hint={
              profile.country
                ? t('search.sameCountryHint')
                : t.rich('search.needCountry', {
                    link: (chunks) => <a href={accountUrl(locale, '/profile')}>{chunks}</a>,
                  })
            }
            defaultChecked={profile.sameCountryOnly}
          />
          <FormCheckbox
            className={styles.check}
            name="sameLanguageOnly"
            label={t('search.sameLanguageOnly')}
            hint={
              profile.language
                ? t('search.sameLanguageHint')
                : t.rich('search.needLanguage', {
                    link: (chunks) => (
                      <Link href={videochatMeHref('profile', 'videochat-language')}>{chunks}</Link>
                    ),
                  })
            }
            defaultChecked={profile.sameLanguageOnly}
          />
          <SubmitButton pendingLabel={t('save.saving')}>{t('save.button')}</SubmitButton>
        </ActionForm>
      </section>
    </VideochatMeFrame>
  );
}
