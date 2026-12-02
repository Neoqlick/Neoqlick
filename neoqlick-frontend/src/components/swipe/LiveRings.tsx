'use client';

import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import type { LiveCard } from '@/lib/api/swipe-social';
import styles from './Live.module.css';

type LiveRingsProps = {
  locale: string;
  streams: LiveCard[];
  blur: boolean;
};

/** Active Live broadcast rings shown above the Swipe deck. */
export function LiveRings({ locale, streams, blur }: LiveRingsProps) {
  const t = useTranslations('Swipe.live');
  if (streams.length === 0) return null;

  return (
    <nav aria-label={t('title')} className={styles.ringsNav}>
      <ul className={styles.rings}>
        {streams.map((stream) => (
          <li key={stream.id} className={styles.ringItem}>
            <Link
              href={stream.mine ? '/swipe/live/go' : `/swipe/live/${stream.id}`}
              prefetch={false}
              className={styles.ringLink}
            >
              <span className={styles.ringAvatarWrap}>
                <span className={styles.ringAvatarInner}>
                  {stream.host.photoId ? (
                    // oxlint-disable-next-line nextjs/no-img-element -- private Swipe photo through BFF route
                    <img
                      src={`/${locale}/swipe/img/${stream.host.photoId}`}
                      alt={stream.host.nickname}
                      className={`${styles.ringImg} ${blur ? styles.blurred : ''}`}
                    />
                  ) : (
                    <span className={styles.ringInitial} aria-hidden="true">
                      {stream.host.nickname.slice(0, 1).toUpperCase()}
                    </span>
                  )}
                </span>
                <span className={styles.ringTag}>{t('liveBadge')}</span>
              </span>
              <span className={styles.ringName}>{stream.host.nickname}</span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
