'use client';

import { useOwnHost } from '@/i18n/webapp-context';
import { PhotoAvatar } from './PhotoAvatar';
import styles from './LiveRingLink.module.css';

type LiveRingLinkProps = {
  locale: string;
  /** The id of the person's Live: the link opens `/swipe/live/<id>`. */
  liveId: string;
  /** Their first live photo (the checked route), or null: the initial shows. */
  photoId: string | null;
  /** Their nickname: the initial when there is no photo. */
  name: string;
  /** The viewer's photo-blur switch. */
  blur: boolean;
  /** The sentence the link is named with: who is live, and that the link watches (translated). */
  label: string;
  /** The word under the circle (LIVE, translated). Left out where the name row says it already. */
  tag?: string;
  /** The circle's diameter as a CSS length. */
  size?: string;
};

/**
 * A person's face with the Live ring, as its own link to their Live. It is never drawn inside
 * another link: the row or header around it keeps its own link to the chat or the profile and this
 * one sits beside it. A plain `<a>`, so the Live is always a full page load: never a client
 * navigation carrying the deck's ad script, never prefetched. The face is decorative; the link is named by `label`, which says who is live.
 */
export function LiveRingLink({
  locale,
  liveId,
  photoId,
  name,
  blur,
  label,
  tag,
  size = '3.5rem',
}: LiveRingLinkProps) {
  const base = useOwnHost() ? `/${locale}` : `/${locale}/swipe`;
  return (
    <a
      href={`${base}/live/${encodeURIComponent(liveId)}`}
      className={styles.link}
      aria-label={label}
    >
      <span className={styles.ring} aria-hidden="true">
        <span className={styles.face}>
          <PhotoAvatar
            locale={locale}
            photoId={photoId}
            blur={blur}
            name={name}
            size={`calc(${size} - 8px)`}
          />
        </span>
      </span>
      {tag ? (
        <span className={styles.tag} aria-hidden="true">
          {tag}
        </span>
      ) : null}
    </a>
  );
}
