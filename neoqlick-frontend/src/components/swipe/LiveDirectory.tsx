'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useState, useTransition } from 'react';
import { Button } from '@/components/ui/Button';
import { Link } from '@/i18n/navigation';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import type { LiveCard } from '@/lib/api/swipe-social';
import { LiveComingUp } from './LiveComingUp';
import { LIVE_POLL_MS } from '@/lib/swipe-live';
import styles from './Live.module.css';
import { Page } from '@/components/ui/Page';

type LiveDirectoryProps = {
  locale: string;
  initial: LiveCard[];
  blur: boolean;
  refreshAction: () => Promise<{ ok: true; items: LiveCard[] } | { ok: false }>;
  /** "Coming up": only an API that says it takes schedules gives it. */
  schedule?: React.ComponentProps<typeof LiveComingUp>;
  /** The person has recorded Lives: a quiet link to them, and only then. */
  hasRecordings?: boolean;
};

/** Swipe Live directory: active broadcasts right now and a Go Live button. */
export function LiveDirectory({
  locale,
  initial,
  blur,
  refreshAction,
  schedule,
  hasRecordings = false,
}: LiveDirectoryProps) {
  const t = useTranslations('Swipe.live');
  const tv = useTranslations('Swipe');
  const [items, setItems] = useState<LiveCard[]>(initial);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    const state = { asking: false, gone: false };
    async function ask() {
      if (state.asking || document.visibilityState !== 'visible') return;
      state.asking = true;
      try {
        const result = await refreshAction();
        if (result.ok && !state.gone) setItems(result.items);
      } catch {
        // The network, or a deploy: the next one asks again.
      } finally {
        state.asking = false;
      }
    }
    const onVisible = () => void ask();
    const timer = setInterval(onVisible, LIVE_POLL_MS);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      state.gone = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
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
          {hasRecordings ? (
            <Link href="/swipe/recordings" prefetch={false} className={styles.recordingsLink}>
              {t('recording.link')}
            </Link>
          ) : null}
        </div>
        <div className={styles.headerActions}>
          <Button variant="secondary" size="sm" disabled={pending} onClick={handleRefresh}>
            {t('refresh')}
          </Button>
          <Button href="/swipe/live/go" prefetch={false}>
            <span className={styles.liveDot} aria-hidden="true" />
            {t('goLive')}
          </Button>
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
          <Button href="/swipe/live/go" prefetch={false}>
            {t('goLive')}
          </Button>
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
                  {stream.title ? <p className={styles.cardTitle}>{stream.title}</p> : null}
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {schedule ? <LiveComingUp {...schedule} /> : null}
    </Page>
  );
}
