'use client';

import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState, useTransition } from 'react';
import type { VoteResult } from '@/app/[locale]/swipe/actions';
import type { SwipeCard } from '@/lib/api/swipe';
import { countryName } from '@/lib/cruising';
import { photoFrame } from '@/lib/photo-frame';
import { useOwnHost } from '@/i18n/webapp-context';
import { profileFacts, swipeProfileHref } from '@/lib/swipe-profile';
import {
  cardPhotoIds,
  cardPhotos,
  cardProfile,
  dragVote,
  isProfileTap,
  mergeCards,
  photoKeyStep,
  restoreCard,
  sameCard,
  stepPhoto,
  TAP_SLOP,
  voteOutcome,
} from './logic';
import { ProfileDialog } from './ProfileDialog';
import { ProfileSafety } from './ProfileSafety';
import { ProfileView } from './ProfileView';
import { ReportForm } from './ReportForm';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import { LiveRingLink } from './LiveRingLink';
import styles from './Swipe.module.css';
import { Icon } from '@/components/ui/Icon';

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
  /** Blocks the person of the photo on screen, in the three apps. */
  blockAction: (input: { photoId: string }) => Promise<{ ok: boolean }>;
  /** They have a photo of their own on view; without one the empty deck offers to share. */
  hasPhotos: boolean;
  /** "Love" left today. */
  superLikesLeft: number;
  /** Photos start blurred until tapped (profile setting). */
  blur: boolean;
};

/**
 * The stack of people (a card is a person with all their photos): drag, the buttons or the arrow
 * keys like (→) or skip (←); ↑ gives a "love" and the undo button brings the last card back.
 * The photo buttons and PageUp / PageDown only change the photo shown.
 * "View profile", or a tap on the photo, opens the person's profile in a dialog made of the
 * card's own data (no request, no navigation: the deck's state survives it); a vote, a report or a
 * block from it is the deck's own, about the photo on screen.
 */
export function SwipeDeck({
  locale,
  initial,
  voteAction,
  undoAction,
  moreAction,
  reportAction,
  blockAction,
  hasPhotos,
  superLikesLeft,
  blur,
}: SwipeDeckProps) {
  const ownHost = useOwnHost();
  const t = useTranslations('Swipe.deck');
  const tp = useTranslations('Swipe.profileView');
  const tg = useTranslations('Swipe.genders');
  const ts = useTranslations('Swipe');
  const tl = useTranslations('Swipe.live');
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
  // The press on the card: where it started, and whether it can still be a tap on the photo.
  const drag = useRef<{
    x: number;
    y: number;
    id: number;
    button: number;
    primary: boolean;
    onPhoto: boolean;
    moved: boolean;
  } | null>(null);
  // The press that ended was a tap on the photo: its click, which comes after it, does what a tap
  // does. Doing it on the release would let a touch's click fall on whatever opened under the finger.
  const tapped = useRef(false);
  const [profileOpen, setProfileOpen] = useState(false);
  // Whether the dialog pushed a history entry that is still on top (the phone's back button pops it).
  const profileEntry = useRef(false);
  // The card the dialog was opened for: what happens to another one does not close it.
  const profileCard = useRef<string | null>(null);
  const profileLink = useRef<HTMLAnchorElement>(null);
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
  // The card is as wide as its 3:4 photo frame (lib/photo-frame): under the height cap it narrows,
  // so nothing of the card shows beside the photo.
  const frame = card ? photoFrame(3, 4, '70dvh') : undefined;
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

  /** Opens the profile from the card's data: a history entry (so back closes it), no navigation. */
  const openProfile = useCallback(() => {
    if (!card || profileOpen) return;
    window.history.pushState(
      { ...(window.history.state as object | null), swipeProfile: true },
      '',
    );
    profileEntry.current = true;
    profileCard.current = card.id;
    setReporting(false);
    setProfileOpen(true);
  }, [card, profileOpen]);

  /** Closes it (Escape, Close, the backdrop, a vote): its history entry goes with it. */
  const closeProfile = useCallback(() => {
    setProfileOpen(false);
    if (profileEntry.current) {
      profileEntry.current = false;
      window.history.back();
    }
  }, []);

  // The phone's back button (or the browser's) closes it and stays on the deck.
  useEffect(() => {
    function onPopState() {
      profileEntry.current = false;
      setProfileOpen(false);
    }
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Focus goes back to the link of the card on screen when it closes (the dialog is gone by then).
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !profileOpen) profileLink.current?.focus();
    wasOpen.current = profileOpen;
  }, [profileOpen]);

  const decide = useCallback(
    (like: boolean, superLike = false): boolean => {
      if (!card) return false;
      if (superLike && loves <= 0) {
        setNotice(t('noLovesLeft'));
        return false;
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
      return true;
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
      // Another person comes to the front: a profile open meanwhile was not theirs.
      closeProfile();
      setCards((current) => restoreCard(current, result.card));
    });
  }, [undoAction, closeProfile, t]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      // The profile is open: its own buttons decide, and no key votes behind it.
      if (profileOpen || reporting || target?.closest('input, textarea, select')) return;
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
  }, [decide, profileOpen, reporting, photos.length, photoIndex, showPhoto]);

  function onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    tapped.current = false;
    // A drag starts on the card, never on its controls: capturing the pointer takes the mouse's
    // click away from them (the reasons of a report could not be chosen).
    if (target.closest('button, a, label, input, textarea, select')) return;
    drag.current = {
      x: event.clientX,
      y: event.clientY,
      id: event.pointerId,
      button: event.button,
      primary: event.isPrimary,
      onPhoto: target.closest('[data-profile-tap]') !== null,
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const press = drag.current;
    if (press?.id !== event.pointerId) return;
    // A drag that comes back to where it started is still a drag.
    if (
      Math.abs(event.clientX - press.x) >= TAP_SLOP ||
      Math.abs(event.clientY - press.y) >= TAP_SLOP
    )
      press.moved = true;
    setDx(event.clientX - press.x);
  }
  function onPointerUp(event: React.PointerEvent<HTMLDivElement>) {
    const press = drag.current;
    if (press?.id !== event.pointerId) return;
    drag.current = null;
    const verdict = dragVote(dx);
    if (verdict) {
      decide(verdict === 'like');
      return;
    }
    setDx(0);
    tapped.current = isProfileTap({
      button: press.button,
      primary: press.primary,
      onPhoto: press.onPhoto,
      moved: press.moved,
      dx: event.clientX - press.x,
      dy: event.clientY - press.y,
    });
  }
  /** A tap on the photo: the first one on a blurred photo reveals it, the next opens the profile. */
  function onCardClick() {
    if (!tapped.current) return;
    tapped.current = false;
    if (blurred && photo) setRevealed(photo.id);
    else openProfile();
  }

  /** A report or a block is final: its card goes, wherever it is, and no vote can be undone now. */
  function dropCard(dropped: SwipeCard, notice: string) {
    undoEpoch.current += 1;
    setCanUndo(false);
    setNotice(notice);
    setDx(0);
    setReporting(false);
    // A vote meanwhile may have moved on: the card is dropped wherever it is.
    for (const id of cardPhotoIds(dropped)) seen.current.add(id);
    setCards((current) => current.filter((other) => !sameCard(other, dropped)));
    if (profileCard.current === dropped.id) closeProfile();
  }

  async function sendReport(reason: string, details: string): Promise<boolean> {
    if (!card) return false;
    // The report is about the photo on screen.
    const result = await reportAction({ photoId: photo?.id ?? card.id, reason, details });
    if (result.ok) dropCard(card, t('reported'));
    else setNotice(t('reportError'));
    return result.ok;
  }

  /** Blocks the person of the photo on screen (the dialog confirmed it first). */
  async function sendBlock(): Promise<boolean> {
    if (!card) return false;
    const result = await blockAction({ photoId: photo?.id ?? card.id });
    if (result.ok) dropCard(card, tp('blocked'));
    return result.ok;
  }

  /** A vote from the dialog is the deck's own: the photo on screen, `recorded`, `gone`, the undo. */
  function voteFromProfile(like: boolean, superLike = false) {
    if (decide(like, superLike)) closeProfile();
  }

  // Age, gender and country, as on the profile (an old API sends no age or country).
  const facts = card
    ? profileFacts({
        age: card.age == null ? null : tp('age', { age: card.age }),
        gender: card.gender ? tg(card.gender) : null,
        country: card.country ? countryName(card.country, locale) : null,
      })
    : [];
  const verdict = dragVote(dx);
  const blurred = blur && photo !== undefined && revealed !== photo.id;

  // What the empty deck offers: take the last decision back, or share your own photos.
  const actions =
    canUndo || !hasPhotos ? (
      <span className={styles.emptyActions}>
        {canUndo ? (
          <Button type="button" variant="ghost" onClick={takeBack}>
            {t('undo')}
          </Button>
        ) : null}
        {hasPhotos ? null : (
          <Button href="/swipe/me" variant="link">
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
            <Button href={`/swipe/matches/${match.id}`}>{t('matchChat')}</Button>
            <Button type="button" variant="ghost" onClick={() => setMatch(null)}>
              {t('matchKeep')}
            </Button>
          </div>
        </output>
      ) : null}

      {card ? (
        // A pointer's shortcut only: the keyboard has the "View profile" link.
        // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
        <div
          key={card.id}
          className={styles.card}
          style={{ width: frame?.width, transform: `translateX(${dx}px) rotate(${dx / 20}deg)` }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onClick={onCardClick}
          onPointerCancel={() => {
            drag.current = null;
            setDx(0);
          }}
          onContextMenu={(event) => event.preventDefault()}
        >
          {/* A 3:4 frame (lib/photo-frame): the photo covers it, no bars. */}
          <div
            className={styles.photoFrame}
            style={{ aspectRatio: frame?.aspectRatio }}
            data-profile-tap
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
            <div className={card.liveId ? styles.nameRowLive : undefined}>
              {card.liveId ? (
                // Only while they are live, small, beside the name: nothing is put over the photo.
                <LiveRingLink
                  locale={locale}
                  liveId={card.liveId}
                  photoId={photos[0]?.id ?? null}
                  name={card.nickname}
                  blur={blur}
                  label={tl('ringLabel', { name: card.nickname })}
                  size="2.25rem"
                />
              ) : null}
              <p className={styles.nickname}>
                {card.nickname}
                {card.verified ? <VerifiedBadge label={ts('verified')} /> : null}
                {facts.length > 0 ? (
                  <span className={styles.gender}> · {facts.join(' · ')}</span>
                ) : null}
              </p>
            </div>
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
            {/* A real address (the middle button and "open in a new tab" work); a plain click opens the dialog. */}
            <a
              ref={profileLink}
              href={swipeProfileHref(locale, card.nickname, ownHost)}
              className={styles.viewProfile}
              onClick={(event) => {
                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
                event.preventDefault();
                openProfile();
              }}
            >
              {tp('viewProfile')}
            </a>
          </div>
          <div className={styles.buttons}>
            <button
              type="button"
              className={styles.skip}
              onClick={() => decide(false)}
              aria-label={t('skip')}
            >
              <Icon name="close" size="lg" />
            </button>
            <button
              type="button"
              className={styles.undo}
              onClick={takeBack}
              disabled={!canUndo}
              aria-label={t('undo')}
              title={t('undo')}
            >
              <Icon name="undo" size="lg" />
            </button>
            <button
              type="button"
              className={styles.love}
              onClick={() => decide(true, true)}
              disabled={loves <= 0}
              aria-label={t('love', { count: loves })}
              title={t('love', { count: loves })}
            >
              <Icon name="star" size="lg" />
            </button>
            <button
              type="button"
              className={styles.like}
              onClick={() => decide(true)}
              aria-label={t('like')}
            >
              <Icon name="heartFilled" size="lg" />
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
            <ReportForm
              onSend={async (reason, details) => {
                await sendReport(reason, details);
              }}
              onCancel={() => setReporting(false)}
            />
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
      {profileOpen && card ? (
        <ProfileDialog
          key={`profile-${card.id}`}
          labelledBy="deck-profile-name"
          onClose={closeProfile}
        >
          <ProfileView
            locale={locale}
            person={cardProfile(card)}
            headingId="deck-profile-name"
            headingLevel={2}
            blur={blur}
            index={photoIndex}
            onIndexChange={showPhoto}
            revealed={revealed}
            onReveal={setRevealed}
          >
            <div className={styles.profileActions}>
              <Button type="button" variant="secondary" onClick={() => voteFromProfile(false)}>
                {tp('pass')}
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={() => voteFromProfile(true, true)}
                disabled={loves <= 0}
              >
                {t('love', { count: loves })}
              </Button>
              <Button type="button" onClick={() => voteFromProfile(true)}>
                {t('like')}
              </Button>
            </div>
            <ProfileSafety nickname={card.nickname} onReport={sendReport} onBlock={sendBlock} />
          </ProfileView>
        </ProfileDialog>
      ) : null}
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
