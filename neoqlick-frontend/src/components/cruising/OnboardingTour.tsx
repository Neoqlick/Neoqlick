import { getTranslations } from 'next-intl/server';
import {
  cruisingPushOffAction,
  cruisingPushStatusAction,
  cruisingPushSubscribeAction,
  cruisingPushUnsubscribeAction,
} from '@/app/[locale]/cruising/push-actions';
import { finishTourAction } from '@/app/[locale]/cruising/onboarding-actions';
import { OlderDevices } from '@/components/notifications/OlderDevices';
import { PushToggle } from '@/components/videochat/PushToggle';
import { Link } from '@/i18n/navigation';
import type { AppLocale } from '@/i18n/routing';
import { listCruisingFavorites, type CruisingStatus } from '@/lib/api/cruising';
import { listCruisingSuggestions } from '@/lib/api/cruising-stats';
import { getPushState } from '@/lib/api/notifications';
import { accountUrl } from '@/lib/account-links';
import { formatRating, spotHref, type Bbox } from '@/lib/cruising';
import { meHref } from '@/lib/cruising-profile';
import styles from './CruisingTour.module.css';
import { FavoriteStar } from './FavoriteStar';
import { TourSteps, type TourStepContent } from './TourSteps';

/**
 * The onboarding tour, shown on the map after entering until it is finished or
 * skipped: the username (the account's), favourites from suggested spots, notifications on this device, and a photo
 * or the verification (both optional). Each step reuses what /me does; it reopens from there.
 */
export async function OnboardingTour({
  locale,
  status,
  near,
}: {
  locale: AppLocale;
  status: CruisingStatus;
  /** The map's view on the grid, to suggest spots near it; none: the member's country. */
  near: Bbox | null;
}) {
  const t = await getTranslations({ locale, namespace: 'Cruising.tour' });
  const tt = await getTranslations({ locale, namespace: 'Cruising.types' });
  const ts = await getTranslations({ locale, namespace: 'Cruising.spot' });
  const tp = await getTranslations({ locale, namespace: 'Cruising.push' });
  const profile = status.profile;
  const [suggestions, favorites, push] = await Promise.all([
    listCruisingSuggestions(near).catch(() => null),
    listCruisingFavorites().catch(() => []),
    getPushState('CRUISING'),
  ]);
  const saved = new Set(favorites.map((favorite) => favorite.spot.id));

  const steps: TourStepContent[] = [
    {
      id: 'nickname',
      title: t('nicknameTitle'),
      content: (
        <>
          <p>{profile ? t('nicknameDone', { nickname: profile.nickname }) : t('nicknameLead')}</p>
          {/* The username and the country are the account's: this step only points there. */}
          <p>
            <a href={accountUrl(locale, '/profile')} className="link-alone">
              {t('nicknameLink')}
            </a>
          </p>
        </>
      ),
    },
    {
      id: 'favorites',
      title: t('favoritesTitle'),
      content: (
        <>
          <p>{near ? t('favoritesLeadNear') : t('favoritesLead')}</p>
          {suggestions === null ? (
            <p>{t('suggestionsError')}</p>
          ) : suggestions.length === 0 ? (
            <p>
              {t('suggestionsEmpty')} <Link href="/cruising/places">{t('browsePlaces')}</Link>
            </p>
          ) : (
            <ul className={styles.suggestions}>
              {suggestions.map((spot) => (
                <li key={spot.id} className={styles.suggestion}>
                  <h4 className={styles.suggestionName}>
                    <Link href={spotHref(spot.slug)} className="link-alone">
                      {spot.name}
                    </Link>
                  </h4>
                  <p>
                    {tt(spot.type)} ·{' '}
                    {spot.ratingCount > 0
                      ? ts('rating', {
                          rating: formatRating(spot.ratingAvg),
                          count: spot.ratingCount,
                        })
                      : ts('noRatings')}
                  </p>
                  <FavoriteStar locale={locale} spotId={spot.id} saved={saved.has(spot.id)} />
                </li>
              ))}
            </ul>
          )}
        </>
      ),
    },
    {
      id: 'notifications',
      title: t('notificationsTitle'),
      content: (
        <>
          <p>{tp('lead')}</p>
          {push ? (
            <PushToggle
              publicKey={push.publicKey}
              pushOn={push.pushOn}
              statusAction={cruisingPushStatusAction}
              locale={locale}
              serviceWorker="/cruising-sw.js"
              namespace="Cruising.push"
              subscribeAction={cruisingPushSubscribeAction}
              unsubscribeAction={cruisingPushUnsubscribeAction}
              offAction={cruisingPushOffAction}
              shared={push.shared}
              older={<OlderDevices locale={locale} devices={push.older} />}
            />
          ) : (
            <p>{tp('unavailable')}</p>
          )}
        </>
      ),
    },
    {
      id: 'profile',
      title: t('profileTitle'),
      content: (
        <>
          <p>{t('profileLead')}</p>
          <p className={styles.links}>
            {profile ? <Link href={meHref('media', 'me-media')}>{t('addPhoto')}</Link> : null}
            {status.verified ? (
              <span>{t('verifiedAlready')}</span>
            ) : profile ? (
              <Link href={meHref('verification', 'me-verification')}>{t('verify')}</Link>
            ) : (
              <span>{t('profileNeedsNickname')}</span>
            )}
          </p>
        </>
      ),
    },
  ];

  // A member who already has a name (every member since it is the account's username)
  // opens the tour after the first step; Back still reaches it, and the account's profile changes the name.
  return (
    <TourSteps
      steps={steps}
      finishAction={finishTourAction.bind(null, locale)}
      start={profile ? 1 : 0}
    />
  );
}
