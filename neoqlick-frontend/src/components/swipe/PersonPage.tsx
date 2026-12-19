'use client';

import { useTranslations } from 'next-intl';
import { useState, useTransition, type ReactNode } from 'react';
import type { VoteResult } from '@/app/[locale]/swipe/actions';
import { Link, useRouter } from '@/i18n/navigation';
import type { AppLocale } from '@/i18n/routing';
import type { SwipePerson } from '@/lib/api/swipe';
import { HighlightCircles } from './HighlightCircles';
import { voteOutcome } from './logic';
import { ProfileSafety } from './ProfileSafety';
import { ProfileView } from './ProfileView';
import styles from './Swipe.module.css';
import { Page } from '@/components/ui/Page';

type PersonPageProps = {
  locale: AppLocale;
  person: SwipePerson;
  /** `/<locale>` on the Swipe host, `/<locale>/swipe` elsewhere: where `highlight/<id>` lives. */
  base: string;
  /** Photos start blurred until revealed (the viewer's setting). */
  blur: boolean;
  /** "Love" left today. */
  superLikesLeft: number;
  voteAction: (photoId: string, like: boolean, superLike?: boolean) => Promise<VoteResult>;
  reportAction: (input: {
    photoId?: string;
    matchId?: string;
    reason: string;
    details?: string;
  }) => Promise<{ ok: boolean }>;
  blockAction: (input: { photoId?: string; matchId?: string }) => Promise<{ ok: boolean }>;
  /** The "Also on" row, rendered by the page from what the API returned (nothing when absent). */
  alsoOn?: ReactNode;
};

/**
 * The page of a person's address: the profile, and what can be done from it. Like, love and pass
 * are the deck's vote on the photo on screen (only when `canVote`), then the deck; a match is
 * talked to; a report is about the photo on screen; a block asks to be confirmed. Their own page
 * is shown as others see it, with a way to edit it.
 */
export function PersonPage({
  locale,
  person,
  base,
  blur,
  superLikesLeft,
  voteAction,
  reportAction,
  blockAction,
  alsoOn,
}: PersonPageProps) {
  const t = useTranslations('Swipe.deck');
  const tp = useTranslations('Swipe.profileView');
  const router = useRouter();
  const [index, setIndex] = useState(0);
  const [loves, setLoves] = useState(superLikesLeft);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const photo = person.photos[Math.max(0, Math.min(index, person.photos.length - 1))];
  const home = person.matchId ? '/swipe/matches' : '/swipe/deck';

  function vote(like: boolean, superLike = false) {
    if (!photo || pending) return;
    if (superLike && loves <= 0) {
      setError(t('noLovesLeft'));
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await voteAction(photo.id, like, superLike);
      const outcome = voteOutcome(result);
      if (outcome === 'failed') {
        setError(!result.ok && result.noLovesLeft ? t('noLovesLeft') : t('voteError'));
        return;
      }
      if (outcome === 'recorded' && superLike) setLoves((left) => left - 1);
      // The deck goes on with the next person; a match is talked to.
      router.push(result.ok && result.match ? `/swipe/matches/${result.match.id}` : '/swipe/deck');
    });
  }

  async function report(reason: string, details: string): Promise<boolean> {
    // The photo on screen; a match with no photo is reported by the match.
    const target = photo ? { photoId: photo.id } : { matchId: person.matchId ?? undefined };
    const result = await reportAction({ ...target, reason, details });
    if (result.ok) router.push(home);
    return result.ok;
  }

  async function block(): Promise<boolean> {
    const result = await blockAction(
      person.matchId ? { matchId: person.matchId } : { photoId: photo?.id },
    );
    if (result.ok) router.push(home);
    return result.ok;
  }

  return (
    <Page width="narrow" className={styles.profilePage}>
      {person.mine ? (
        <p className={styles.hint} role="note">
          {tp('mineLead')}
        </p>
      ) : null}
      {/* The Destacados of Flashes, above the photos: a circle each. */}
      <HighlightCircles
        locale={locale}
        circles={person.flashHighlights ?? []}
        mine={Boolean(person.mine)}
        base={base}
      />
      <ProfileView
        locale={locale}
        person={person}
        headingId="person-name"
        headingLevel={1}
        blur={blur}
        index={index}
        onIndexChange={setIndex}
        alsoOn={alsoOn}
      >
        {person.mine ? (
          <div className={styles.profileActions}>
            <Link href="/swipe/me/profile" className={styles.primary}>
              {tp('edit')}
            </Link>
          </div>
        ) : (
          <>
            <div className={styles.profileActions}>
              {person.matchId ? (
                <Link href={`/swipe/matches/${person.matchId}`} className={styles.primary}>
                  {tp('message')}
                </Link>
              ) : null}
              {person.canVote ? (
                <>
                  <button
                    type="button"
                    className={styles.ghost}
                    disabled={pending}
                    onClick={() => vote(false)}
                  >
                    {tp('pass')}
                  </button>
                  <button
                    type="button"
                    className={styles.ghost}
                    disabled={pending || loves <= 0}
                    onClick={() => vote(true, true)}
                  >
                    {t('love', { count: loves })}
                  </button>
                  <button
                    type="button"
                    className={styles.primary}
                    disabled={pending}
                    onClick={() => vote(true)}
                  >
                    {t('like')}
                  </button>
                </>
              ) : null}
            </div>
            {error ? (
              <p role="alert" className={styles.error}>
                {error}
              </p>
            ) : null}
            <ProfileSafety nickname={person.nickname} onReport={report} onBlock={block} />
          </>
        )}
      </ProfileView>
      {person.highlights && person.highlights.length > 0 ? (
        <section className={styles.highlightsSection} aria-labelledby="person-highlights-title">
          <h2 id="person-highlights-title" className={styles.highlightsHeading}>
            {tp('highlightsTitle')}
          </h2>
          <ul className={styles.highlightsGrid}>
            {person.highlights.map((item, idx) => (
              <li key={item.id} className={styles.highlightTile}>
                {/* oxlint-disable-next-line nextjs/no-img-element -- private highlight image through BFF route */}
                <img
                  src={`/${locale}/swipe/img/${item.id}`}
                  alt={tp('highlightAlt', { nickname: person.nickname, number: idx + 1 })}
                  className={styles.highlightImage}
                  draggable={false}
                />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </Page>
  );
}
