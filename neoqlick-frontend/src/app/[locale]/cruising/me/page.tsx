import { getTranslations } from 'next-intl/server';
import { MeFragmentRedirect } from '@/components/app/MeFragmentRedirect';
import me from '@/components/app/MeSections.module.css';
import { ProfileHeader } from '@/components/cruising/ProfileHeader';
import { FocusOnMount } from '@/components/cruising/FocusOnMount';
import { RunningTimer } from '@/components/cruising/TimerPanel';
import { endTimerFromOverviewAction } from '../safety-actions';
import { firstParam } from '@/lib/format';
import card from '@/components/cruising/CruisingCard.module.css';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Link } from '@/i18n/navigation';
import { getMyCruisingMedia } from '@/lib/api/cruising';
import { listAdultBlocks } from '@/lib/api/adult';
import { getMyTimer } from '@/lib/api/cruising-safety';
import { accountUrl } from '@/lib/account-links';
import { profileHref } from '@/lib/profile-address';
import { isShellHost } from '@/lib/hosts';
import { requestHost } from '@/lib/request-host';
import {
  ME_FRAGMENTS,
  meHref,
  meSections,
  offersVerification,
  PROFILE_GAPS,
  profileCompleteness,
  type MeSection,
} from '@/lib/cruising-profile';
import { loadMe, MeFrame, meMetadata } from './shell';

export const generateMetadata = ({ params }: { params: Promise<{ locale: string }> }) =>
  meMetadata(params);

type PageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ timerEnded?: string | string[] }>;
};

/**
 * My Cruising profile, the home (design "My profile", version 3), in the order of the other apps:
 * my card as others see it with Edit and "See it", what my profile misses, the app's own (a
 * running safety timer) and the pages of the sections with the state of each. The timer keeps its
 * old `#timer` anchor, which the safety emails and pushes link to.
 */
export default async function CruisingMePage({ params, searchParams }: PageProps) {
  const context = await loadMe(params);
  if (!context.ok) return context.gate;
  const { locale, status } = context;
  const t = await getTranslations({ locale, namespace: 'Cruising.me' });
  const tt = await getTranslations({ locale, namespace: 'CruisingSafety.timer' });
  const profile = status.profile;
  // Any member can run a timer, a username or not; when it cannot be read, say so and point to it.
  const [timerResult, media, blocks] = await Promise.all([
    getMyTimer().then(
      (value) => ({ ok: true as const, value }),
      () => ({ ok: false as const, value: null }),
    ),
    profile?.nickname ? getMyCruisingMedia().catch(() => null) : Promise.resolve(null),
    listAdultBlocks('CRUISING').catch(() => null),
  ]);

  const timer = timerResult.value;
  // The confirmation is true only while no timer runs (an old link must not tell a running one is over).
  const timerEnded =
    Boolean(firstParam((await searchParams).timerEnded)) && timerResult.ok && !timer;

  // What others see: the public album's live items, the cover first.
  const publicItems = (media?.items ?? []).filter(
    (item) => item.album === 'PUBLIC' && item.status === 'LIVE',
  );
  const cover =
    publicItems.find((item) => item.cover && item.kind === 'PHOTO') ??
    publicItems.find((item) => item.kind === 'PHOTO');
  const sections = meSections(Boolean(profile?.nickname));
  // Without a name in Cruising the API gives no profile at all: there is nothing to measure, and
  // the one thing to do is the notice's (a meter of "0 of 5" would only repeat it).
  const completeness = profile
    ? profileCompleteness({ profile, hasPhoto: publicItems.some((item) => item.kind === 'PHOTO') })
    : null;
  // A section that needs a username is not open without one: its gap would only send the person
  // back here. The username and the country are the account's and always open.
  const missing = (completeness?.missing ?? []).filter(
    (gap) => PROFILE_GAPS[gap] === 'account' || sections.includes(PROFILE_GAPS[gap]),
  );
  const offerBadge =
    Boolean(profile?.nickname) &&
    offersVerification({ verified: status.verified, status: status.verification.status });
  const panel = `${card.card} ${card.panel}`;

  // The state of each section, in a few words (the lead of the section is on its own page).
  const states: Record<MeSection, string> = {
    profile: profile
      ? [
          profile.bio.trim() ? t('states.bio') : null,
          profile.lookingFor.length > 0
            ? t('states.lookingFor', { count: profile.lookingFor.length })
            : null,
        ]
          .filter(Boolean)
          .join(' · ') || t('states.profileEmpty')
      : // Nothing is known of a bio the API does not give: only when it shows is true.
        t('states.profileNoName'),
    media: media ? t('states.media', { count: media.items.length }) : t('sectionLeads.media'),
    verification: status.verified
      ? t('states.verification.APPROVED')
      : t(`states.verification.${status.verification.status}`),
    // Either email (the alerts or the favourites' daily one) is "emails on".
    notifications: t(
      status.emailAlerts || status.favoriteEmails ? 'states.emailOn' : 'states.emailOff',
    ),
    safety: !timerResult.ok
      ? t('sectionLeads.safety')
      : timer
        ? t('states.timerOn')
        : t('states.timerOff'),
    privacy:
      blocks === null
        ? t('states.blockedUnknown')
        : blocks.length === 0
          ? t('states.blockedNone')
          : t('states.blocked', { count: blocks.length }),
  };

  const gapLink = (gap: keyof typeof PROFILE_GAPS) => {
    const target = PROFILE_GAPS[gap];
    const label = t(`gaps.${gap}`);
    return target === 'account' ? (
      <a href={accountUrl(locale, '/profile')} className={me.gap}>
        {label}
      </a>
    ) : (
      <Link href={meHref(target)} className={me.gap}>
        {label}
      </Link>
    );
  };

  const seeIt = profile?.nickname
    ? profileHref('cruising', profile.nickname, !isShellHost(await requestHost()))
    : null;
  const aside =
    profile?.nickname && seeIt ? (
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
          <div className={me.actions}>
            <Button href={meHref('profile')} size="sm">
              {t('edit')}
            </Button>
            <Button href={seeIt.href} external={seeIt.short} variant="secondary" size="sm">
              {t('seeIt')}
            </Button>
          </div>
        </ProfileHeader>
      </section>
    ) : null;

  return (
    <MeFrame locale={locale} status={status} title={t('title')} lead={t('lead')} aside={aside}>
      <MeFragmentRedirect map={ME_FRAGMENTS} sections={sections} />
      {!timerResult.ok ? (
        <section id="timer" className={panel} aria-labelledby="me-timer">
          <h2 id="me-timer" className={card.title}>
            {tt('title')}
          </h2>
          <p className={me.muted}>{tt('loadError')}</p>
          <p>
            <Link href={meHref('safety', 'timer')}>{t('sections.safety')}</Link>
          </p>
        </section>
      ) : timer ? (
        <section id="timer" className={panel} aria-labelledby="me-timer">
          <h2 id="me-timer" className={card.title}>
            {tt('title')}
          </h2>
          <RunningTimer
            locale={locale}
            timer={timer}
            idPrefix="me-timer"
            endAction={endTimerFromOverviewAction.bind(null, locale)}
          />
        </section>
      ) : null}

      {timerEnded ? (
        <FocusOnMount>
          <Alert tone="success">{tt('ended')}</Alert>
        </FocusOnMount>
      ) : null}
      {profile?.nickname ? null : (
        <Alert tone="warning">
          {t.rich('needUsername', {
            link: (chunks) => <a href={accountUrl(locale, '/profile')}>{chunks}</a>,
          })}
        </Alert>
      )}

      {completeness && missing.length > 0 ? (
        <section className={panel} aria-labelledby="me-complete">
          <h2 id="me-complete" className={card.title}>
            {t('completeTitle')}
          </h2>
          <progress
            className={me.meter}
            value={completeness.done}
            max={completeness.total}
            aria-labelledby="me-complete"
            aria-describedby="me-complete-value"
          />
          <p id="me-complete-value" className={me.muted}>
            {t('completeValue', { done: completeness.done, total: completeness.total })}
          </p>
          <ul className={me.gaps} aria-label={t('missingLead')}>
            {missing.map((gap) => (
              <li key={gap}>{gapLink(gap)}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {offerBadge ? (
        <section className={panel} aria-labelledby="me-badge">
          <h2 id="me-badge" className={card.title}>
            {t('badgeTitle')}
          </h2>
          <p className={me.muted}>
            {t.rich('badgeOffer', {
              link: (chunks) => <Link href={meHref('verification')}>{chunks}</Link>,
            })}
          </p>
        </section>
      ) : null}

      <section className={panel} aria-labelledby="me-sections">
        <h2 id="me-sections" className={card.title}>
          {t('sectionsTitle')}
        </h2>
        <ul className={me.sections}>
          {sections.map((section) => (
            <li key={section} className={me.section}>
              <Link href={meHref(section)} className={me.sectionLink}>
                {t(`sections.${section}`)}
              </Link>
              <p className={me.state}>{states[section]}</p>
            </li>
          ))}
        </ul>
      </section>
    </MeFrame>
  );
}
