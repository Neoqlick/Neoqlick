import { Button } from '@/components/ui/Button';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import type { AppLocale } from '@/i18n/routing';
import type { SwipeMatch } from '@/lib/api/swipe';
import { swipeProfileHref } from '@/lib/swipe-profile';
import { LiveRingLink } from './LiveRingLink';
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
  /** What a shared Live is in the place of the last message. */
  sharedLive: string;
  verified: string;
  profile: string;
  album: (count: number) => string;
  unread: (count: number) => string;
  viewProfileOf: (nickname: string) => string;
  /** The word under a live person's face (LIVE). */
  live: string;
  /** Names the link of a live person's face: who is live and that it opens their Live. */
  liveOf: (nickname: string) => string;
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
      {matches.map((match) => {
        const liveId = match.partner.liveId ?? null;
        const row = Boolean(match.partner.nickname) && !compact;
        return (
          <li
            key={match.id}
            className={
              liveId
                ? `${styles.matchRow} ${styles.matchRowLive}`
                : row
                  ? styles.matchRow
                  : undefined
            }
          >
            {liveId ? (
              // The face is its own link to the Live, beside the row's link to the chat: never inside it.
              <LiveRingLink
                locale={locale}
                liveId={liveId}
                photoId={match.partner.photoId}
                name={match.partner.nickname}
                blur={blur}
                label={labels.liveOf(match.partner.nickname)}
                tag={labels.live}
                size="3.5rem"
              />
            ) : null}
            <MatchLink
              href={`/swipe/matches/${match.id}`}
              id={match.id}
              className={styles.matchItem}
            >
              {liveId ? null : match.partner.photoId ? (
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
                  <span className={styles.matchName}>{match.partner.nickname}</span>
                  {match.partner.verified ? <VerifiedBadge label={labels.verified} /> : null}
                </strong>
                <span>
                  {match.lastMessage
                    ? `${match.lastMessage.mine ? `${labels.you}: ` : ''}${match.lastMessage.liveShare ? labels.sharedLive : match.lastMessage.text}`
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
            {row ? (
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
        );
      })}
    </ul>
  );
}
