'use client';

import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState, useTransition } from 'react';
import { Link } from '@/i18n/navigation';
import type { VoteResult } from '@/app/[locale]/swipe/actions';
import type { SwipeCard } from '@/lib/api/swipe';
import {
  cardPhotoIds,
  cardPhotos,
  dragVote,
  mergeCards,
  photoKeyStep,
  restoreCard,
  sameCard,
  stepPhoto,
  voteOutcome,
} from './logic';
import { ReportForm } from './ReportForm';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import styles from './Swipe.module.css';

type SwipeDeckProps = {
  locale: string;
  initial: SwipeCard[];
  voteAction: (photoId: string, like: boolean, superLike?: boolean) => Promise<VoteResult>;
  undoAction: () => Promise<{ ok: true; card: SwipeCard } | { ok: false }>;
  moreAction: () => Promise<SwipeCard[]>;
  reportAction: (input: {
    photoId: string;
    reason: string;
    details?: string;
  }) => Promise<{ ok: boolean }>;
  /** They have a photo of their own on view; without one the empty deck offers to share. */
  hasPhotos: boolean;
  /** "Love" left today. */
  superLikesLeft: number;
  /** Photos start blurred until tapped (profile setting). */
  blur: boolean;
};

/**
 * The stack of people (a card is a person with all their photos): drag, the buttons or the arrow
 * keys like (→) or skip (←); ↑ gives a "love" and the undo button brings the last card back
 * (architecture 4.10, 6.2). The photo buttons and PageUp / PageDown only change the photo shown;
 * they are apart from the card itself, which will open the profile on tap.
 */
export function SwipeDeck({
  locale,
  initial,
  voteAction,
  undoAction,
  moreAction,
  reportAction,
  hasPhotos,
  superLikesLeft,
  blur,
}: SwipeDeckProps) {
  const t = useTranslations('Swipe.deck');
  const tg = useTranslations('Swipe.genders');
  const ts = useTranslations('Swipe');
  const ti = useTranslations('Videochat.interests');
  const [cards, setCards] = useState(initial);
  const [dx, setDx] = useState(0);
  const [match, setMatch] = useState<{ id: string; nickname: string } | null>(null);
  const [reporting, setReporting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [exhausted, setExhausted] = useState(initial.length === 0);
  const [loves, setLoves] = useState(superLikesLeft);
  const [canUndo, setCanUndo] = useState(false);
  const [revealed, setRevealed] = useState<string | null>(null);
  // The photo shown, kept with the card it belongs to: another card starts at its first photo.
  const [shown, setShown] = useState<{ card: string; index: number }>({ card: '', index: 0 });
  const [, startTransition] = useTransition();
  const seen = useRef(new Set<string>());
  const drag = useRef<{ x: number; id: number } | null>(null);
  const loading = useRef(false);
  const deck = useRef<HTMLDivElement>(null);
  // Bumped by a report: a vote still in flight must not offer an undo afterwards.
  const undoEpoch = useRef(0);
  // Whether the vote that can be undone was a love: undoing it gives it back.
  const lastWasLove = useRef(false);
  const card = cards[0];
  const photos = card ? cardPhotos(card) : [];
  const photoIndex = card && shown.card === card.id ? Math.min(shown.index, photos.length - 1) : 0;
  const photo = photos[photoIndex];
  // Only the next photo is loaded ahead.
  const preload = photos.length > 1 ? photos[(photoIndex + 1) % photos.length] : undefined;

  /** Another photo of the same person: a "show photo" tap only counts for the photo it was on. */
  const cardId = card?.id ?? '';
  const showPhoto = useCallback(
    (index: number) => {
      setRevealed(null);
      setShown({ card: cardId, index });
    },
    [cardId],
  );

  const refill = useCallback(() => {
    if (loading.current || exhausted) return;
    loading.current = true;
    void moreAction().then((items) => {
      loading.current = false;
      setCards((current) => {
        const next = mergeCards(current, items, seen.current);
        if (next.length === current.length) setExhausted(true);
        return next;
      });
    });
  }, [moreAction, exhausted]);

  useEffect(() => {
    if (cards.length < 3) refill();
  }, [cards.length, refill]);

  const next = useCallback(() => {
    setDx(0);
    setReporting(false);
    setCards((current) => {
      if (current[0]) for (const id of cardPhotoIds(current[0])) seen.current.add(id);
      return current.slice(1);
    });
  }, []);

  const decide = useCallback(
    (like: boolean, superLike = false) => {
      if (!card) return;
      if (superLike && loves <= 0) {
        setNotice(t('noLovesLeft'));
        return;
      }
      // The photo on screen addresses the person (any of their live photos does).
      const id = photo?.id ?? card.id;
      const voted = card;
      const epoch = undoEpoch.current;
      next();
      setNotice(null);
      if (superLike) setLoves((left) => left - 1);
      startTransition(async () => {
        const result = await voteAction(id, like, superLike);
        const outcome = voteOutcome(result);
        if (outcome === 'gone' || outcome === 'ignored') {
          // Nothing was recorded (the photo is gone, or the vote had counted already): go on
          // quietly, no love spent and nothing to undo.
          setCanUndo(false);
          if (superLike) setLoves((left) => left + 1);
          if (outcome === 'gone') {
            // Perhaps only that photo is gone: the person may come in the next deck with the rest.
            for (const other of cardPhotoIds(voted)) if (other !== id) seen.current.delete(other);
            setExhausted(false);
          }
          return;
        }
        if (!result.ok) {
          setCanUndo(false);
          if (superLike) setLoves(result.noLovesLeft ? 0 : (left) => left + 1);
          setNotice(result.noLovesLeft ? t('noLovesLeft') : t('voteError'));
          return;
        }
        setCanUndo(!result.match && epoch === undoEpoch.current);
        lastWasLove.current = superLike;
        if (result.match) setMatch(result.match);
      });
    },
    [card, photo, loves, next, voteAction, t],
  );

  const takeBack = useCallback(() => {
    setCanUndo(false);
    startTransition(async () => {
      const result = await undoAction();
      if (!result.ok) {
        setNotice(t('undoError'));
        return;
      }
      setNotice(null);
      if (lastWasLove.current) setLoves((left) => left + 1);
      lastWasLove.current = false;
      for (const id of cardPhotoIds(result.card)) seen.current.delete(id);
      setExhausted(false);
      setCards((current) => restoreCard(current, result.card));
    });
  }, [undoAction, t]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (reporting || target?.closest('input, textarea, select')) return;
      // Alt+Left and the like are the browser's.
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const step = photoKeyStep(event.key);
      if (step !== 0) {
        // Outside the deck, or with one photo, these keys scroll the page as always.
        if (photos.length < 2 || (target !== document.body && !deck.current?.contains(target)))
          return;
        event.preventDefault();
        showPhoto(stepPhoto(photoIndex, step, photos.length));
        return;
      }
      // On a photo's button the arrows do not vote: they read as "next photo" there.
      if (target?.closest('[data-photo-step]')) return;
      if (event.key === 'ArrowRight') decide(true);
      if (event.key === 'ArrowLeft') decide(false);
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        decide(true, true);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [decide, reporting, photos.length, photoIndex, showPhoto]);

  function onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    // A drag starts on the card, never on its controls: capturing the pointer takes the mouse's
    // click away from them (the reasons of a report could not be chosen).
    if ((event.target as HTMLElement).closest('button, a, label, input, textarea, select')) return;
    drag.current = { x: event.clientX, id: event.pointerId };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    if (drag.current?.id === event.pointerId) setDx(event.clientX - drag.current.x);
  }
  function onPointerUp(event: React.PointerEvent<HTMLDivElement>) {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    const verdict = dragVote(dx);
    if (verdict) decide(verdict === 'like');
    else setDx(0);
  }

  async function sendReport(reason: string, details: string) {
    if (!card) return;
    const reported = card;
    // The report is about the photo on screen.
    const result = await reportAction({ photoId: photo?.id ?? card.id, reason, details });
    if (result.ok) {
      // A report is never undone: the last vote can't be taken back any more.
      undoEpoch.current += 1;
      setCanUndo(false);
      setNotice(t('reported'));
      setDx(0);
      setReporting(false);
      // The reported card, wherever it is: a vote meanwhile may have moved on.
      for (const id of cardPhotoIds(reported)) seen.current.add(id);
      setCards((current) => current.filter((other) => !sameCard(other, reported)));
    } else {
      setNotice(t('reportError'));
    }
  }

  const verdict = dragVote(dx);
  const blurred = blur && photo !== undefined && revealed !== photo.id;

  // What the empty deck offers: take the last decision back, or share your own photos.
  const actions =
    canUndo || !hasPhotos ? (
      <span className={styles.emptyActions}>
        {canUndo ? (
          <button type="button" className={styles.ghost} onClick={takeBack}>
            {t('undo')}
          </button>
        ) : null}
        {hasPhotos ? null : (
          <Button href="/swipe/photos" variant="link">
            {t('shareYours')}
          </Button>
        )}
      </span>
    ) : null;

  return (
    <div className={styles.deck} ref={deck}>
      {match ? (
        <output className={styles.match}>
          <strong>{t('matchTitle', { nickname: match.nickname })}</strong>
          <span>{t('matchBody')}</span>
          <div className={styles.matchActions}>
            <Link href={`/swipe/matches/${match.id}`} className={styles.primary}>
              {t('matchChat')}
            </Link>
            <button type="button" className={styles.ghost} onClick={() => setMatch(null)}>
              {t('matchKeep')}
            </button>
          </div>
        </output>
      ) : null}

      {card ? (
        <div
          key={card.id}
          className={styles.card}
          style={{ transform: `translateX(${dx}px) rotate(${dx / 20}deg)` }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => {
            drag.current = null;
            setDx(0);
          }}
          onContextMenu={(event) => event.preventDefault()}
        >
          {/* The frame keeps the first photo's shape for every photo: nothing moves when it changes. */}
          <div
            className={styles.photoFrame}
            style={{ aspectRatio: `${card.width} / ${card.height}` }}
          >
            {/* Private image through this site's route (BFF): next/image can't fetch it. */}
            {/* oxlint-disable-next-line nextjs/no-img-element */}
            <img
              key={photo?.id}
              src={`/${locale}/swipe/img/${photo?.id ?? card.id}`}
              alt={t('photoAlt', { nickname: card.nickname, number: photoIndex + 1 })}
              className={`${styles.photo} ${blurred ? styles.blurred : ''}`}
              draggable={false}
            />
            {preload ? (
              // oxlint-disable-next-line nextjs/no-img-element -- the next photo, loaded ahead
              <img
                src={`/${locale}/swipe/img/${preload.id}`}
                alt=""
                className={styles.preload}
                aria-hidden="true"
                draggable={false}
              />
            ) : null}
            {blurred ? (
              <button
                type="button"
                className={styles.reveal}
                onClick={() => setRevealed(photo?.id ?? card.id)}
              >
                {t('reveal')}
              </button>
            ) : null}
            {photos.length > 1 ? (
              <>
                <output className={styles.photoCounter}>
                  {t('photoCounter', { number: photoIndex + 1, count: photos.length })}
                </output>
                <button
                  type="button"
                  data-photo-step
                  className={`${styles.photoStep} ${styles.photoPrev}`}
                  onClick={() => showPhoto(stepPhoto(photoIndex, -1, photos.length))}
                  aria-label={t('photoPrev')}
                >
                  ‹
                </button>
                <button
                  type="button"
                  data-photo-step
                  className={`${styles.photoStep} ${styles.photoNext}`}
                  onClick={() => showPhoto(stepPhoto(photoIndex, 1, photos.length))}
                  aria-label={t('photoNext')}
                >
                  ›
                </button>
              </>
            ) : null}
            {card.lovesYou ? <span className={styles.lovesYou}>{t('lovesYou')}</span> : null}
            {verdict ? (
              <span
                className={verdict === 'like' ? styles.stampLike : styles.stampSkip}
                aria-hidden="true"
              >
                {verdict === 'like' ? t('like') : t('skip')}
              </span>
            ) : null}
          </div>
          <div className={styles.cardInfo}>
            <p className={styles.nickname}>
              {card.nickname}
              {card.verified ? <VerifiedBadge label={ts('verified')} /> : null}
              {card.gender ? <span className={styles.gender}> · {tg(card.gender)}</span> : null}
            </p>
            {card.bio ? <p className={styles.bio}>{card.bio}</p> : null}
            {card.interests.length > 0 ? (
              <ul className={styles.chips}>
                {card.interests.map((interest) => (
                  <li key={interest}>{ti(interest)}</li>
                ))}
              </ul>
            ) : null}
            <p className={styles.ref}>
              {t('ref')} <code>{photo?.ref ?? card.ref}</code>
            </p>
          </div>
          <div className={styles.buttons}>
            <button
              type="button"
              className={styles.skip}
              onClick={() => decide(false)}
              aria-label={t('skip')}
            >
              ✕
            </button>
            <button
              type="button"
              className={styles.undo}
              onClick={takeBack}
              disabled={!canUndo}
              aria-label={t('undo')}
              title={t('undo')}
            >
              ↺
            </button>
            <button
              type="button"
              className={styles.love}
              onClick={() => decide(true, true)}
              disabled={loves <= 0}
              aria-label={t('love', { count: loves })}
              title={t('love', { count: loves })}
            >
              ★
            </button>
            <button
              type="button"
              className={styles.like}
              onClick={() => decide(true)}
              aria-label={t('like')}
            >
              ♥
            </button>
          </div>
          <button
            type="button"
            className={styles.reportLink}
            onClick={() => setReporting((open) => !open)}
          >
            {t('report')}
          </button>
          {reporting ? (
            <ReportForm onSend={sendReport} onCancel={() => setReporting(false)} />
          ) : null}
        </div>
      ) : (
        <div className={styles.empty}>
          {exhausted ? (
            <EmptyState title={t('emptyTitle')} body={t('emptyBody')} action={actions} />
          ) : (
            <>
              <p>{t('loading')}</p>
              {actions}
            </>
          )}
        </div>
      )}
      {notice ? <output className={styles.notice}>{notice}</output> : null}
      {/* The keys only help while there is a card to decide on. */}
      {card ? (
        <p className={styles.keysHint}>
          {t('keysHint')}
          {photos.length > 1 ? ` · ${t('photoKeysHint')}` : ''}
        </p>
      ) : null}
    </div>
  );
}
