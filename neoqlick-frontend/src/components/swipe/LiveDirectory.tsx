'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useState, useTransition } from 'react';
import { Link } from '@/i18n/navigation';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import type { LiveCard } from '@/lib/api/swipe-social';
import { LIVE_POLL_MS } from '@/lib/swipe-live';
import styles from './Live.module.css';
import { Page } from '@/components/ui/Page';

type LiveDirectoryProps = {
  locale: string;
  initial: LiveCard[];
  blur: boolean;
  refreshAction: () => Promise<{ ok: true; items: LiveCard[] } | { ok: false }>;
};

/** Swipe Live directory: active broadcasts right now and a Go Live button. */
export function LiveDirectory({ locale, initial, blur, refreshAction }: LiveDirectoryProps) {
  const t = useTranslations('Swipe.live');
  const tv = useTranslations('Swipe');
  const [items, setItems] = useState<LiveCard[]>(initial);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      void refreshAction().then((result) => {
        if (result.ok) setItems(result.items);
      });
    }, LIVE_POLL_MS);
    return () => clearInterval(timer);
  }, [refreshAction]);

  function handleRefresh() {
    startTransition(async () => {
      const result = await refreshAction();
      if (result.ok) setItems(result.items);
    });
  }

  return (
    <Page width="wide" className={styles.page}>
      <header className={styles.header}>
        <div className={styles.headerText}>
          <h1 className={styles.title}>{t('title')}</h1>
          <p className={styles.lead}>{t('lead')}</p>
        </div>
        <div className={styles.headerActions}>
          <button type="button" className={styles.ghost} disabled={pending} onClick={handleRefresh}>
            {t('refresh')}
          </button>
          <Link href="/swipe/live/go" prefetch={false} className={styles.primary}>
            <span className={styles.liveDot} aria-hidden="true" />
            {t('goLive')}
          </Link>
        </div>
      </header>

      {items.length === 0 ? (
        <section className={styles.notice}>
          <span className={styles.emptyRing} aria-hidden="true">
            <span className={styles.liveBadge}>
              <span className={styles.liveDot} />
              {t('liveBadge')}
            </span>
          </span>
          <p>{t('empty')}</p>
          <Link href="/swipe/live/go" prefetch={false} className={styles.primary}>
            {t('goLive')}
          </Link>
        </section>
      ) : (
        <ul className={styles.grid}>
          {items.map((stream) => (
            <li key={stream.id}>
              <Link
                href={stream.mine ? '/swipe/live/go' : `/swipe/live/${stream.id}`}
                prefetch={false}
                className={styles.card}
              >
                <div className={styles.thumbWrap}>
                  {stream.host.photoId ? (
                    // oxlint-disable-next-line nextjs/no-img-element -- private Swipe photo through BFF route
                    <img
                      src={`/${locale}/swipe/img/${stream.host.photoId}`}
                      alt={stream.host.nickname}
                      className={`${styles.thumb} ${blur ? styles.blurred : ''}`}
                      loading="lazy"
                    />
                  ) : (
                    <div className={styles.thumbFallback} aria-hidden="true">
                      {stream.host.nickname.slice(0, 1).toUpperCase()}
                    </div>
                  )}
                  <div className={styles.cardBadges}>
                    <span className={styles.liveBadge}>
                      <span className={styles.liveDot} aria-hidden="true" />
                      {t('liveBadge')}
                    </span>
                    <span className={styles.viewerPill}>
                      {t('viewersCount', { count: stream.viewerCount })}
                    </span>
                  </div>
                </div>
                <div className={styles.cardBody}>
                  <span className={styles.cardHost}>
                    <span className={styles.cardHostName}>{stream.host.nickname}</span>
                    {stream.host.verified ? <VerifiedBadge label={tv('verified')} /> : null}
                  </span>
                  <p className={styles.cardTitle}>{stream.title}</p>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}
