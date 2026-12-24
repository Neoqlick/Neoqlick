'use client';

import { useTranslations } from 'next-intl';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import { useOwnHost } from '@/i18n/webapp-context';
import type { SwipeShareCard } from '@/lib/api/swipe';
import { PhotoAvatar } from './PhotoAvatar';
import styles from './LiveShareCard.module.css';

/**
 * A Live shared in a chat, in the state the API gave it at the last read. On air: one link to the
 * room (a plain `<a>`, so it is a full page load, as the ring of a live face), named by who is
 * live. Ended or not available: plain text, no link, and for the last one no name and no photo. A
 * share with no card (older than the last 100 messages, or an API that sends none) is not available.
 */
export function LiveShareCard({
  locale,
  card,
  blur,
}: {
  locale: string;
  card: SwipeShareCard | undefined;
  blur: boolean;
}) {
  const t = useTranslations('Swipe.chat.liveCard');
  const tv = useTranslations('Swipe');
  const base = useOwnHost() ? `/${locale}` : `/${locale}/swipe`;

  if (card?.state === 'live') {
    const { host, id, title } = card.live;
    return (
      <a
        href={`${base}/live/${encodeURIComponent(id)}`}
        className={styles.card}
        aria-label={t('by', { nickname: host.nickname })}
      >
        <span className={styles.who}>
          {' '}
          <PhotoAvatar
            locale={locale}
            photoId={host.photoId}
            blur={blur}
            name={host.nickname}
            size="2.5rem"
          />
          <span className={styles.text}>
            <span className={styles.name}>
              {host.nickname}
              {host.verified ? <VerifiedBadge label={tv('verified')} /> : null}
            </span>
            {title ? <span className={styles.title}>{title}</span> : null}
          </span>
        </span>
        <span className={styles.go} aria-hidden="true">
          <span className={styles.tag}>{t('live')}</span>
          <span className={styles.watch}>{t('watch')}</span>
        </span>{' '}
      </a>
    );
  }
  if (card?.state === 'ended') {
    return (
      <span className={styles.card}>
        <span className={styles.text}>
          <span className={styles.name}>{card.live.host.nickname}</span>
          <span className={styles.plain}>{t('ended')}</span>
        </span>
      </span>
    );
  }
  return <span className={`${styles.card} ${styles.plain}`}>{t('unavailable')}</span>;
}
