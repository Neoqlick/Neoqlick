import { Button } from '@/components/ui/Button';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import type { AppLocale } from '@/i18n/routing';
import type { SwipeMatch } from '@/lib/api/swipe';
import { swipeProfileHref } from '@/lib/swipe-profile';
import { MatchLink } from './MatchLink';
import styles from './Swipe.module.css';

/**
 * The matches, newest conversation first. `compact` is the list beside a chat: no separate
 * "Profile" box (the chat's title opens it).
 */
/** What the list says, already translated (the pages hold the typed translators). */
export type MatchLabels = {
  you: string;
  noMessages: string;
  verified: string;
  profile: string;
  album: (count: number) => string;
  unread: (count: number) => string;
  viewProfileOf: (nickname: string) => string;
};

export function MatchList({
  locale,
  matches,
  blur,
  compact = false,
  className,
  ownHost = true,
  labels,
}: {
  labels: MatchLabels;
  locale: AppLocale;
  matches: SwipeMatch[];
  blur: boolean;
  compact?: boolean;
  className?: string;
  /** False on the app host, where a profile has no short address. */
  ownHost?: boolean;
}) {
  return (
    <ul className={[styles.matchList, className ?? ''].filter(Boolean).join(' ')}>
      {matches.map((match) => (
        <li
          key={match.id}
          className={match.partner.nickname && !compact ? styles.matchRow : undefined}
        >
          <MatchLink href={`/swipe/matches/${match.id}`} id={match.id} className={styles.matchItem}>
            {match.partner.photoId ? (
              // oxlint-disable-next-line nextjs/no-img-element -- private image through the BFF route
              <img
                src={`/${locale}/swipe/img/${match.partner.photoId}`}
                alt=""
                className={`${styles.avatar} ${blur ? styles.blurred : ''}`}
                // The list beside a chat is hidden on a phone: its avatars are not fetched there.
                loading={compact ? 'lazy' : undefined}
              />
            ) : (
              <span className={styles.avatar} aria-hidden="true" />
            )}
            <span className={styles.matchText}>
              <strong>
                {match.partner.nickname}
                {match.partner.verified ? <VerifiedBadge label={labels.verified} /> : null}
              </strong>
              <span>
                {match.lastMessage
                  ? `${match.lastMessage.mine ? `${labels.you}: ` : ''}${match.lastMessage.text}`
                  : labels.noMessages}
              </span>
              {match.partner.albumPhotos > 0 ? (
                <span className={styles.hint}>🔒 {labels.album(match.partner.albumPhotos)}</span>
              ) : null}
            </span>
            {match.unread > 0 ? (
              <span className={styles.unread} aria-label={labels.unread(match.unread)}>
                {match.unread}
              </span>
            ) : null}
          </MatchLink>
          {match.partner.nickname && !compact ? (
            // A plain link, never prefetched: opening a profile is the person's own act.
            <Button
              href={swipeProfileHref(locale, match.partner.nickname, ownHost)}
              external
              variant="ghost"
              size="sm"
              aria-label={labels.viewProfileOf(match.partner.nickname)}
            >
              {labels.profile}
            </Button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
