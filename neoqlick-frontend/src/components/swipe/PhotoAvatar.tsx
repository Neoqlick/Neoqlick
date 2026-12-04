'use client';

import { useState, type CSSProperties } from 'react';
import styles from './PhotoAvatar.module.css';

type PhotoAvatarProps = {
  locale: string;
  /** The person's first LIVE public profile photo, or null: the initial shows then. */
  photoId: string | null;
  /** Their nickname: the initial when there is no photo or it fails to load. */
  name: string;
  /** The viewer's photo-blur switch (`blurPhotos`): the photo is blurred exactly as the deck's. */
  blur: boolean;
  /** Any CSS length (default 2rem); the initial's size follows it. */
  size?: string;
  /** The circles beyond the first screen load only when scrolled to. */
  lazy?: boolean;
  className?: string;
};

/**
 * The one avatar of Flash (6.2.1.18 rule 1): the tray's circles, the viewer's header and card, and
 * the activity sheet's rows all draw a person with it. It shows the person's profile photo through
 * the website's checked route `/swipe/img/[id]` (which answers 404 for a photo the viewer may not
 * see, and then the initial shows instead), respects `blurPhotos`, and is decorative: the person's
 * name is always next to it as text.
 */
export function PhotoAvatar({
  locale,
  photoId,
  name,
  blur,
  size = '2rem',
  lazy = false,
  className,
}: PhotoAvatarProps) {
  const [failed, setFailed] = useState<string | null>(null);
  const showPhoto = Boolean(photoId) && failed !== photoId;
  return (
    <span
      className={`${styles.avatar} ${className ?? ''}`}
      style={{ '--avatar-size': size } as CSSProperties}
      aria-hidden="true"
    >
      {showPhoto ? (
        // oxlint-disable-next-line nextjs/no-img-element -- private Swipe photo through the BFF route
        <img
          src={`/${locale}/swipe/img/${photoId}`}
          alt=""
          loading={lazy ? 'lazy' : 'eager'}
          draggable={false}
          data-blurred={blur ? 'true' : 'false'}
          className={`${styles.image} ${blur ? styles.blur : ''}`}
          onError={() => setFailed(photoId)}
        />
      ) : (
        <span className={styles.initial}>{name.slice(0, 1).toUpperCase() || '?'}</span>
      )}
    </span>
  );
}
