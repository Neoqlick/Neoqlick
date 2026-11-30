import { getTranslations } from 'next-intl/server';
import { MeFragmentRedirect } from '@/components/cruising/MeFragmentRedirect';
import { ProfileHeader } from '@/components/cruising/ProfileHeader';
import { RunningTimer } from '@/components/cruising/TimerPanel';
import card from '@/components/cruising/CruisingCard.module.css';
import styles from '@/components/cruising/CruisingProfile.module.css';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Link } from '@/i18n/navigation';
import { getMyCruisingMedia } from '@/lib/api/cruising';
import { getMyTimer } from '@/lib/api/cruising-safety';
import { accountUrl } from '@/lib/account-links';
import { memberHref } from '@/lib/cruising';
import { meHref, meSections, PROFILE_GAPS, profileCompleteness } from '@/lib/cruising-profile';
import { loadMe, MeFrame, meMetadata } from './shell';

export const generateMetadata = ({ params }: { params: Promise<{ locale: string }> }) =>
  meMetadata(params);

type PageProps = { params: Promise<{ locale: string }> };

/**
 * My Cruising profile, the overview (architecture 10.5.1, point 5): a running safety timer, how
 * others see me, what my profile misses and the pages of its sections. The timer keeps its old
 * `#timer` anchor, which the safety emails and pushes link to.
 */
export default async function CruisingMePage({ params }: PageProps) {
  const context = await loadMe(params);
  if (!context.ok) return context.gate;
  const { locale, status } = context;
  const t = await getTranslations({ locale, namespace: 'Cruising.me' });
  const tt = await getTranslations({ locale, namespace: 'CruisingSafety.timer' });
  const profile = status.profile;
  const [timer, media] = await Promise.all([
    profile ? getMyTimer().catch(() => null) : Promise.resolve(null),
    profile?.nickname ? getMyCruisingMedia().catch(() => null) : Promise.resolve(null),
  ]);

  // What others see: the public album's live items, the cover first.
  const publicItems = (media?.items ?? []).filter(
    (item) => item.album === 'PUBLIC' && item.status === 'LIVE',
  );
  const cover =
    publicItems.find((item) => item.cover && item.kind === 'PHOTO') ??
    publicItems.find((item) => item.kind === 'PHOTO');
  const completeness = profileCompleteness({
    profile,
    hasPhoto: publicItems.some((item) => item.kind === 'PHOTO'),
    verification: status.verification.status,
    verified: status.verified,
  });
  const panel = `${card.card} ${card.panel}`;
  const sections = meSections(Boolean(profile?.nickname));

  return (
    <MeFrame locale={locale} status={status} title={t('title')} lead={t('lead')}>
      <MeFragmentRedirect />
      {profile?.nickname ? null : (
        <Alert tone="warning">
          {t.rich('needUsername', {
            link: (chunks) => <a href={accountUrl(locale, '/profile')}>{chunks}</a>,
          })}
        </Alert>
      )}

      {timer ? (
        <section id="timer" className={panel} aria-labelledby="me-timer">
          <h2 id="me-timer" className={card.title}>
            {tt('title')}
          </h2>
          <RunningTimer locale={locale} timer={timer} idPrefix="me-timer" />
        </section>
      ) : null}

      {profile?.nickname ? (
        <div className={styles.overview}>
          <section className={panel} aria-labelledby="me-preview">
            <h2 id="me-preview" className={card.title}>
              {t('previewTitle')}
            </h2>
            <ProfileHeader
              locale={locale}
              variant="preview"
              member={{
                nickname: profile.nickname,
                verified: status.verified,
                coverId: cover?.id ?? null,
                bio: profile.bio,
                country: profile.country,
                lookingFor: profile.lookingFor,
                age: null,
                badges: profile.badges,
              }}
            >
              <p>
                <Button href={memberHref(profile.nickname)} variant="outline" size="sm">
                  {t('viewProfile')}
                </Button>
              </p>
            </ProfileHeader>
          </section>

          <section className={panel} aria-labelledby="me-complete">
            <h2 id="me-complete" className={card.title}>
              {t('completeTitle')}
            </h2>
            <progress
              className={styles.meter}
              value={completeness.done}
              max={completeness.total}
              aria-labelledby="me-complete"
              aria-describedby="me-complete-value"
            />
            <p id="me-complete-value" className={styles.muted}>
              {t('completeValue', { done: completeness.done, total: completeness.total })}
            </p>
            {completeness.missing.length === 0 ? (
              <p>{t('completeDone')}</p>
            ) : (
              <>
                <p className={styles.subTitle} id="me-missing">
                  {t('missingLead')}
                </p>
                <ul className={styles.gaps} aria-labelledby="me-missing">
                  {completeness.missing.map((gap) => (
                    <li key={gap}>
                      <Link href={meHref(PROFILE_GAPS[gap])} className={styles.gap}>
                        {t(`gaps.${gap}`)}
                      </Link>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>
        </div>
      ) : null}

      <section className={styles.group} aria-labelledby="me-sections">
        <h2 id="me-sections" className={styles.groupTitle}>
          {t('sectionsTitle')}
        </h2>
        <ul className={styles.sectionCards}>
          {sections.map((section) => (
            <li key={section} className={styles.sectionCard}>
              <Link href={meHref(section)} className={styles.sectionCardLink}>
                {t(`sections.${section}`)}
              </Link>
              <p className={styles.muted}>{t(`sectionLeads.${section}`)}</p>
            </li>
          ))}
        </ul>
      </section>
    </MeFrame>
  );
}
