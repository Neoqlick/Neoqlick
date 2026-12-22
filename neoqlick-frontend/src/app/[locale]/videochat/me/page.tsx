import { getTranslations } from 'next-intl/server';
import { AccountSettingsLink } from '@/components/account/AccountSettingsLink';
import { MeFragmentRedirect } from '@/components/app/MeFragmentRedirect';
import { MeShell } from '@/components/app/MeShell';
import { WeekStats } from '@/components/app/WeekStats';
import styles from '@/components/app/MeSections.module.css';
import { Button } from '@/components/ui/Button';
import { InstallApp } from '@/components/videochat/InstallApp';
import { PublicCard } from '@/components/videochat/PublicCard';
import cardStyles from '@/components/videochat/PublicCard.module.css';
import { Link } from '@/i18n/navigation';
import { accountUrl } from '@/lib/account-links';
import { listAdultBlocks } from '@/lib/api/adult';
import { getVideochatWeekStats } from '@/lib/api/videochat';
import {
  VIDEOCHAT_GAPS,
  VIDEOCHAT_ME_FRAGMENTS,
  VIDEOCHAT_ME_SECTIONS,
  videochatCompleteness,
  videochatMeHref,
  type VideochatGap,
} from '@/lib/videochat-me';
import { languageName } from '@/lib/videochat-options';
import { BackToRoom, loadVideochatMe, RulesNotice, videochatMeMetadata } from './shell';
import { onShellHost } from '@/lib/shell-request';

type PageProps = { params: Promise<{ locale: string }> };

export const generateMetadata = ({ params }: PageProps) => videochatMeMetadata(params);

/**
 * My profile, the home (design "My profile", version 3): my card as the people I talk to see it,
 * what my profile misses, my week and the pages of the sections with the state of each.
 */
export default async function VideochatMePage({ params }: PageProps) {
  const { locale, status } = await loadVideochatMe(params);
  const profile = status.profile;
  const t = await getTranslations({ locale, namespace: 'Videochat.me' });
  const tg = await getTranslations({ locale, namespace: 'Videochat.genders' });
  const ts = await getTranslations({ locale, namespace: 'Videochat.stats' });
  const [stats, blocks] = await Promise.all([
    getVideochatWeekStats().catch(() => null),
    listAdultBlocks('VIDEOCHAT').catch(() => null),
  ]);
  const completeness = videochatCompleteness(profile);

  const states = {
    profile:
      [
        profile.language
          ? t('states.language', { language: languageName(profile.language, locale) })
          : null,
        profile.interests.length > 0
          ? t('states.interests', { count: profile.interests.length })
          : null,
      ]
        .filter(Boolean)
        .join(' · ') || t('states.profileEmpty'),
    search: [
      profile.seeking.length > 0
        ? profile.seeking.map((gender) => tg(gender)).join(', ')
        : t('states.everyone'),
      profile.sameCountryOnly ? t('states.sameCountry') : null,
      profile.sameLanguageOnly ? t('states.sameLanguage') : null,
    ]
      .filter(Boolean)
      .join(' · '),
    privacy: t(profile.nickname === null ? 'states.nameHidden' : 'states.nameShown'),
    notifications: !status.pushPublicKey
      ? t('states.pushUnavailable')
      : t(status.peakAlerts ? 'states.peakOn' : 'states.peakOff'),
    verification: t(`states.verification.${status.verification.status}`),
    blocked:
      blocks === null
        ? t('states.blockedUnknown')
        : blocks.length === 0
          ? t('states.blockedNone')
          : t('states.blocked', { count: blocks.length }),
  } as const;

  const gapLink = (gap: VideochatGap) => {
    const label = t(`gaps.${gap}`);
    const anchor = VIDEOCHAT_GAPS[gap];
    return anchor ? (
      <Link href={videochatMeHref('profile', anchor)} className={styles.gap}>
        {label}
      </Link>
    ) : (
      <a href={accountUrl(locale, '/profile')} className={styles.gap}>
        {label}
      </a>
    );
  };

  return (
    <MeShell
      title={t('title')}
      lead={t('lead')}
      aside={
        <PublicCard
          locale={locale}
          headingId="videochat-me-card"
          profile={{
            nickname: profile.nickname,
            gender: profile.gender,
            country: profile.country,
            language: profile.language,
            interests: profile.interests,
            verified: status.verification.status === 'APPROVED',
          }}
        >
          <div className={styles.actions}>
            <Button href={videochatMeHref('profile')} size="sm">
              {t('edit')}
            </Button>
          </div>
        </PublicCard>
      }
    >
      <MeFragmentRedirect map={VIDEOCHAT_ME_FRAGMENTS} sections={VIDEOCHAT_ME_SECTIONS} />
      <RulesNotice locale={locale} accepted={status.onboarded} />

      {completeness.missing.length > 0 ? (
        <section className={styles.panel} aria-labelledby="videochat-me-complete">
          <h2 id="videochat-me-complete" className={styles.panelTitle}>
            {t('completeTitle')}
          </h2>
          <progress
            className={styles.meter}
            value={completeness.done}
            max={completeness.total}
            aria-labelledby="videochat-me-complete"
            aria-describedby="videochat-me-complete-value"
          />
          <p id="videochat-me-complete-value" className={styles.muted}>
            {t('completeValue', { done: completeness.done, total: completeness.total })}
          </p>
          <ul className={styles.gaps} aria-label={t('missingLabel')}>
            {completeness.missing.map((gap) => (
              <li key={gap}>{gapLink(gap)}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {stats ? (
        <div className={styles.panel}>
          <WeekStats
            title={ts('title')}
            lead={ts('lead')}
            locale={locale}
            previousLabel={(count) => ts('previous', { count })}
            items={(['chats', 'likes', 'contacts'] as const).map((key) => ({
              label: ts(key),
              value: stats.week[key],
              previous: stats.previousWeek[key],
            }))}
          />
        </div>
      ) : null}

      <section aria-labelledby="videochat-me-sections" className={styles.panel}>
        <h2 id="videochat-me-sections" className={styles.panelTitle}>
          {t('sectionsTitle')}
        </h2>
        <ul className={styles.sections}>
          {VIDEOCHAT_ME_SECTIONS.map((section) => (
            <li key={section} className={styles.section}>
              <Link href={videochatMeHref(section)} className={styles.sectionLink}>
                {t(`sections.${section}.title`)}
              </Link>
              <p className={styles.state}>{states[section]}</p>
            </li>
          ))}
        </ul>
      </section>

      {/* The app host has its own invitation, to install Neoqlick. */}
      {(await onShellHost()) ? null : (
        <InstallApp className={`${styles.panel} ${cardStyles.install}`} />
      )}
      <div>
        <BackToRoom locale={locale} />
        <AccountSettingsLink locale={locale} />
      </div>
    </MeShell>
  );
}
