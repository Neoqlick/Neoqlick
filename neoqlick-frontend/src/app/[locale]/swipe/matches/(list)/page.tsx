import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import styles from '@/components/swipe/Swipe.module.css';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import { AdZone } from '@/components/videochat/AdZone';
import { Link } from '@/i18n/navigation';
import { resolveCruisingLocale } from '@/i18n/locale';
import { getSwipeStatus, listMySwipePhotos, listSwipeMatches } from '@/lib/api/swipe';
import { hasLivePhoto } from '@/lib/swipe-photos';
import { swipeProfileHref } from '@/lib/swipe-profile';
import { requireUser } from '@/lib/auth/session';
import { inboxPageUrl } from '@/lib/inbox-links';
import adult from '@/components/adult/adult.module.css';
import { SwipeGate } from '../../Gate';
import { Page } from '@/components/ui/Page';

/** Behind the account: kept out of search results. */
export const metadata: Metadata = { robots: { index: false, follow: false } };

type PageProps = { params: Promise<{ locale: string }> };

/** People who liked me and whom I liked, newest conversation first. */
export default async function SwipeMatchesPage({ params }: PageProps) {
  const locale = resolveCruisingLocale((await params).locale);
  await requireUser(locale, `/${locale}/swipe/matches`);
  const status = await getSwipeStatus();
  const gate = await SwipeGate({ locale, status });
  if (gate) return gate;
  const t = await getTranslations({ locale, namespace: 'Swipe.matches' });
  const tv = await getTranslations({ locale, namespace: 'Swipe' });
  const tp = await getTranslations({ locale, namespace: 'Swipe.profileView' });
  const [matches, photos] = await Promise.all([
    listSwipeMatches(),
    listMySwipePhotos().catch(() => null),
  ]);

  return (
    <Page as="section" width="narrow" className={styles.chat}>
      <h1 className={adult.pageTitle}>{t('title')}</h1>
      <p className={adult.muted}>
        {photos === null || hasLivePhoto(photos) ? t('lead') : t('leadNoPhotos')}
      </p>
      <p>
        <a href={inboxPageUrl(locale)}>{t('inbox')}</a>
      </p>
      {matches.length === 0 ? (
        <EmptyState
          title={t('emptyTitle')}
          body={t('emptyBody')}
          action={<Button href="/swipe/deck">{t('emptyAction')}</Button>}
        />
      ) : (
        <ul className={styles.matchList}>
          {matches.map((match) => (
            <li key={match.id} className={match.partner.nickname ? styles.matchRow : undefined}>
              <Link href={`/swipe/matches/${match.id}`} className={styles.matchItem}>
                {match.partner.photoId ? (
                  // oxlint-disable-next-line nextjs/no-img-element -- private image through the BFF route
                  <img
                    src={`/${locale}/swipe/img/${match.partner.photoId}`}
                    alt=""
                    className={`${styles.avatar} ${status.profile?.blurPhotos ? styles.blurred : ''}`}
                  />
                ) : (
                  <span className={styles.avatar} aria-hidden="true" />
                )}
                <span className={styles.matchText}>
                  <strong>
                    {match.partner.nickname}
                    {match.partner.verified ? <VerifiedBadge label={tv('verified')} /> : null}
                  </strong>
                  <span>
                    {match.lastMessage
                      ? `${match.lastMessage.mine ? `${t('you')}: ` : ''}${match.lastMessage.text}`
                      : t('noMessages')}
                  </span>
                  {match.partner.albumPhotos > 0 ? (
                    <span className={styles.hint}>
                      🔒 {tv('album.matchHint', { count: match.partner.albumPhotos })}
                    </span>
                  ) : null}
                </span>
                {match.unread > 0 ? (
                  <span className={styles.unread} aria-label={t('unread', { count: match.unread })}>
                    {match.unread}
                  </span>
                ) : null}
              </Link>
              {match.partner.nickname ? (
                // A plain link, never prefetched: opening a profile is the person's own act.
                <a
                  href={swipeProfileHref(locale, match.partner.nickname)}
                  className={styles.matchProfile}
                  aria-label={tp('viewProfileOf', { nickname: match.partner.nickname })}
                >
                  {tp('profile')}
                </a>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <AdZone app="swipe" zone="pages" />
    </Page>
  );
}
