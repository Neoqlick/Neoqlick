import { getTranslations } from 'next-intl/server';
import { AlsoOnRow } from '@/components/adult/AlsoOnRow';
import { MeFragmentRedirect } from '@/components/app/MeFragmentRedirect';
import { MeShell } from '@/components/app/MeShell';
import { WeekStats } from '@/components/app/WeekStats';
import { AccountSettingsLink } from '@/components/account/AccountSettingsLink';
import { HighlightCircles } from '@/components/swipe/HighlightCircles';
import { MyPhotos } from '@/components/swipe/MyPhotos';
import { ProfileView } from '@/components/swipe/ProfileView';
import styles from '@/components/app/MeSections.module.css';
import swipeStyles from '@/components/swipe/SwipeMe.module.css';
import { Button } from '@/components/ui/Button';
import { Tabs } from '@/components/ui/Tabs';
import { Link } from '@/i18n/navigation';
import { accountUrl } from '@/lib/account-links';
import { listAdultBlocks } from '@/lib/api/adult';
import {
  getSwipeCard,
  getSwipeStats,
  listMySwipePhotos,
  MAX_ALBUM_PHOTOS,
  type MyPhoto,
} from '@/lib/api/swipe';
import {
  hasOldMark,
  isActivePhoto,
  photosOfTab,
  seeItHref,
  SWIPE_GAPS,
  SWIPE_ME_FRAGMENTS,
  SWIPE_ME_SECTIONS,
  swipeCompleteness,
  swipeMeHref,
  swipeMeTab,
} from '@/lib/swipe-me';
import { hasLivePhoto } from '@/lib/swipe-photos';
import { isShellHost } from '@/lib/hosts';
import { requestHost } from '@/lib/request-host';
import { requestWebapp } from '@/lib/webapp-request';
import { uploadAlbumPhotoAction, uploadPhotoAction } from '../actions';
import { loadSwipeMe, swipeMeMetadata } from './shell';

export const generateMetadata = ({ params }: { params: Promise<{ locale: string }> }) =>
  swipeMeMetadata(params);

type PageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ tab?: string | string[] }>;
};

/** Public photos a person can keep (the API's limit). */
const MAX_PUBLIC_PHOTOS = 10;

/**
 * My profile, the home (design "My profile", version 3): my card as others see it, what my profile
 * misses, my photos in two tabs, my week and the pages of the sections with the state of each.
 * Without the card (an API without it, or an error) everything else still works.
 */
export default async function SwipeMePage({ params, searchParams }: PageProps) {
  const context = await loadSwipeMe(params);
  if (!context.ok) return context.gate;
  const { locale, status } = context;
  const profile = status.profile;
  const tab = swipeMeTab((await searchParams).tab);
  const t = await getTranslations({ locale, namespace: 'Swipe.me' });
  const tg = await getTranslations({ locale, namespace: 'Swipe.genders' });
  const ts = await getTranslations({ locale, namespace: 'Swipe.stats' });

  const [card, photos, blocks] = await Promise.all([
    getSwipeCard().catch(() => null),
    listMySwipePhotos().catch((): MyPhoto[] | null => null),
    listAdultBlocks('SWIPE').catch(() => null),
  ]);
  // Figures only matter once there are photos for others to see.
  const stats = photos && hasLivePhoto(photos) ? await getSwipeStats().catch(() => null) : null;

  const completeness = swipeCompleteness({
    hasPhoto: photos ? hasLivePhoto(photos) : null,
    bio: profile.bio,
    interests: profile.interests,
    gender: profile.gender,
  });
  const seeIt = seeItHref(profile.nickname, isShellHost(await requestHost()) ? locale : undefined);

  const inTab = photos ? photosOfTab(photos, tab) : [];
  const anyMarked = photos ? photos.some(hasOldMark) : false;
  const activeInTab = inTab.filter(isActivePhoto).length;
  const max = tab === 'album' ? MAX_ALBUM_PHOTOS : MAX_PUBLIC_PHOTOS;
  const canAdd = status.canUpload && activeInTab < max;
  const album = tab === 'album';
  const addNote = !status.canUpload ? (
    profile.nickname ? (
      <p className={styles.hint}>{t('photos.cannotAdd')}</p>
    ) : (
      <p className={styles.hint}>
        {t.rich('photos.nicknameFirst', {
          link: (chunks) => <a href={accountUrl(locale, '/profile')}>{chunks}</a>,
        })}
      </p>
    )
  ) : (
    <p className={styles.hint}>{t(album ? 'photos.albumFull' : 'photos.full')}</p>
  );

  const states = {
    profile:
      [
        profile.bio ? t('states.bio') : null,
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
      t('states.ages', { min: profile.ageMin, max: profile.ageMax }),
    ].join(' · '),
    privacy: profile.blurPhotos ? t('states.blurOn') : t('states.blurOff'),
    notifications: profile.emailAlerts ? t('states.emailOn') : t('states.emailOff'),
    verification: t(`states.verification.${status.verification.status}`),
    blocked:
      blocks === null
        ? t('states.blockedUnknown')
        : blocks.length === 0
          ? t('states.blockedNone')
          : t('states.blocked', { count: blocks.length }),
  } as const;

  const gapLink = (gap: keyof typeof SWIPE_GAPS) => {
    const label = t(`gaps.${gap}`);
    if (gap === 'gender') {
      return (
        <a href={accountUrl(locale, '/profile')} className={styles.gap}>
          {label}
        </a>
      );
    }
    const target = SWIPE_GAPS[gap];
    return (
      <Link href={swipeMeHref(target.section, target.anchor)} className={styles.gap}>
        {label}
      </Link>
    );
  };

  const aside = card ? (
    <div className={styles.cardBox}>
      <ProfileView
        locale={locale}
        person={card}
        headingId="swipe-me-card"
        headingLevel={2}
        blur={false}
        alsoOn={<AlsoOnRow locale={locale} page="swipe" alsoOn={card.alsoOn} mine />}
      >
        <div className={styles.actions}>
          <Button href={swipeMeHref('profile')} size="sm">
            {t('edit')}
          </Button>
          {seeIt ? (
            <Button href={seeIt} external variant="secondary" size="sm">
              {t('seeIt')}
            </Button>
          ) : null}
        </div>
      </ProfileView>
    </div>
  ) : null;

  return (
    <MeShell title={t('title')} lead={t('lead')} aside={aside}>
      <MeFragmentRedirect map={SWIPE_ME_FRAGMENTS} sections={SWIPE_ME_SECTIONS} />

      {completeness.missing.length > 0 ? (
        <section className={styles.panel} aria-labelledby="swipe-me-complete">
          <h2 id="swipe-me-complete" className={styles.panelTitle}>
            {t('completeTitle')}
          </h2>
          <progress
            className={styles.meter}
            value={completeness.done}
            max={completeness.total}
            aria-labelledby="swipe-me-complete"
            aria-describedby="swipe-me-complete-value"
          />
          <p id="swipe-me-complete-value" className={styles.muted}>
            {t('completeValue', { done: completeness.done, total: completeness.total })}
          </p>
          <ul className={styles.gaps} aria-label={t('missingLabel')}>
            {completeness.missing.map((gap) => (
              <li key={gap}>{gapLink(gap)}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* The Destacados of Flashes: circles, "New" and the editor of each; the archive is
          one step away. */}
      <div className={styles.panel}>
        <HighlightCircles
          locale={locale}
          circles={card?.flashHighlights ?? []}
          mine
          base={(await requestWebapp()) === 'swipe' ? `/${locale}` : `/${locale}/swipe`}
        />
        <p>
          <Link href="/swipe/my-flashes" className="link-alone">
            {t('myFlashesLink')} →
          </Link>
        </p>
        <p>
          <Link href="/swipe/archive" className="link-alone">
            {t('archiveLink')} →
          </Link>
        </p>
      </div>

      <section
        id={album ? 'swipe-album' : 'swipe-photos'}
        className={styles.panel}
        aria-labelledby="swipe-me-photos"
      >
        <h2 id="swipe-me-photos" className={styles.panelTitle}>
          {t('photos.title')}
        </h2>
        <Tabs
          label={t('photos.tabsLabel')}
          className={swipeStyles.tabs}
          items={[
            { href: '/swipe/me', label: t('photos.tabPhotos'), current: !album },
            { href: '/swipe/me?tab=album', label: t('photos.tabAlbum'), current: album },
          ]}
        />
        <p className={styles.muted}>
          {t(album ? 'photos.albumLead' : 'photos.lead', { count: activeInTab, max })}
        </p>
        {photos === null ? (
          <p role="alert">{t('photos.loadError')}</p>
        ) : (
          <MyPhotos
            key={tab}
            locale={locale}
            photos={inTab}
            album={album}
            anyMarked={anyMarked}
            canAdd={canAdd}
            addNote={addNote}
            rules={t('photos.rules')}
            uploadAction={(album ? uploadAlbumPhotoAction : uploadPhotoAction).bind(null, locale)}
          />
        )}
      </section>

      {stats ? (
        <div className={styles.panel}>
          <WeekStats
            title={ts('title')}
            lead={ts('lead')}
            locale={locale}
            previousLabel={(count) => ts('previous', { count })}
            items={(['views', 'likes', 'loves', 'matches'] as const).map((key) => ({
              label: ts(key),
              value: stats.week[key],
              previous: stats.previousWeek[key],
            }))}
          />
        </div>
      ) : null}

      <section aria-labelledby="swipe-me-sections" className={styles.panel}>
        <h2 id="swipe-me-sections" className={styles.panelTitle}>
          {t('sectionsTitle')}
        </h2>
        <ul className={styles.sections}>
          {SWIPE_ME_SECTIONS.map((section) => (
            <li key={section} className={styles.section}>
              <Link href={swipeMeHref(section)} className={styles.sectionLink}>
                {t(`sections.${section}.title`)}
              </Link>
              <p className={styles.state}>{states[section]}</p>
            </li>
          ))}
        </ul>
      </section>

      <AccountSettingsLink locale={locale} />
    </MeShell>
  );
}
