import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import styles from '@/components/swipe/Swipe.module.css';
import { AdZone } from '@/components/videochat/AdZone';
import { resolveCruisingLocale } from '@/i18n/locale';
import { getSwipeStatus, listMySwipePhotos } from '@/lib/api/swipe';
import { hasLivePhoto } from '@/lib/swipe-photos';
import { requireUser } from '@/lib/auth/session';
import { inboxPageUrl } from '@/lib/inbox-links';
import adult from '@/components/adult/adult.module.css';
import { SwipeGate } from '../../Gate';
import { MatchList } from '@/components/swipe/MatchList';
import layout from '@/components/swipe/Matches.module.css';
import { listMatches } from '@/lib/swipe-matches';
import { onShellHost } from '@/lib/shell-request';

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
  const tl = await getTranslations({ locale, namespace: 'Swipe.live' });
  const labels = {
    you: t('you'),
    noMessages: t('noMessages'),
    sharedLive: t('sharedLive'),
    verified: tv('verified'),
    profile: tp('profile'),
    album: (count: number) => tv('album.matchHint', { count }),
    unread: (count: number) => t('unread', { count }),
    viewProfileOf: (nickname: string) => tp('viewProfileOf', { nickname }),
    live: tl('liveBadge'),
    liveOf: (nickname: string) => tl('ringLabel', { name: nickname }),
  };
  const onShell = await onShellHost();
  const [matches, photos] = await Promise.all([
    listMatches(),
    listMySwipePhotos().catch(() => null),
  ]);

  return (
    <section className={styles.chat}>
      <h1 className={adult.pageTitle}>{t('title')}</h1>
      <p className={adult.muted}>
        {photos === null || hasLivePhoto(photos) ? t('lead') : t('leadNoPhotos')}
      </p>
      <p>
        <a href={inboxPageUrl(locale, onShell)} className="link-alone">
          {t('inbox')}
        </a>
      </p>
      {matches.length === 0 ? (
        <EmptyState
          title={t('emptyTitle')}
          body={t('emptyBody')}
          action={<Button href="/swipe/deck">{t('emptyAction')}</Button>}
        />
      ) : (
        <>
          <MatchList
            locale={locale}
            matches={matches}
            blur={status.profile?.blurPhotos ?? false}
            className={layout.pageList}
            ownHost={!onShell}
            labels={labels}
          />
          <div className={layout.pick}>
            <EmptyState title={t('pickTitle')} body={t('pick')} />
          </div>
        </>
      )}
      <AdZone app="swipe" zone="pages" />
    </section>
  );
}
