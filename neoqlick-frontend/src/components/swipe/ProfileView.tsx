'use client';

import { useTranslations } from 'next-intl';
import { useState, type CSSProperties, type ReactNode } from 'react';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import { countryName } from '@/lib/cruising';
import { profileFacts } from '@/lib/swipe-profile';
import { stepPhoto, type ProfileData } from './logic';
import styles from './ProfileView.module.css';

type ProfileViewProps = {
  locale: string;
  person: ProfileData;
  /** The id of the name's heading, which labels the dialog or the page. */
  headingId: string;
  /** 1 on the page of the address, 2 inside the dialog. */
  headingLevel: 1 | 2;
  /** Photos start blurred until revealed (the viewer's setting). */
  blur: boolean;
  /**
   * The photo shown and the photo revealed, when the owner of the view keeps them (the deck keeps
   * them so a vote from the dialog is about the photo on screen). Without them the view keeps its
   * own.
   */
  index?: number;
  onIndexChange?: (index: number) => void;
  revealed?: string | null;
  onReveal?: (photoId: string) => void;
  /** What can be done about the person: the owner of the view brings it. */
  children?: ReactNode;
};

/**
 * The frame takes the shown photo's own proportion, so a photo is never cropped (its watermark stays
 * whole) and never framed by bars. A photo taller than the space allowed is narrowed instead of
 * letterboxed: the width is capped at the maximum height times the photo's ratio.
 */
export function photoFrame(width: number, height: number): CSSProperties {
  return {
    aspectRatio: `${width} / ${height}`,
    width: `min(100%, calc(var(--profile-photo-max, min(70dvh, 40rem)) * ${width} / ${height}))`,
  };
}

/**
 * A person's profile: their photos (previous and next, as on the card), name, badge, age, gender,
 * country, interests and bio, and "loves you". It only shows what it is given: it asks for
 * nothing and knows nothing of the deck, so the dialog on the deck, the page of the address and,
 * later, "My profile" are the same view.
 */

export function ProfileView({
  locale,
  person,
  headingId,
  headingLevel,
  blur,
  index,
  onIndexChange,
  revealed,
  onReveal,
  children,
}: ProfileViewProps) {
  const t = useTranslations('Swipe.deck');
  const tp = useTranslations('Swipe.profileView');
  const tg = useTranslations('Swipe.genders');
  const ts = useTranslations('Swipe');
  const ti = useTranslations('Videochat.interests');
  const [ownIndex, setOwnIndex] = useState(0);
  const [ownRevealed, setOwnRevealed] = useState<string | null>(null);
  const { photos } = person;
  const current = Math.max(0, Math.min(index ?? ownIndex, photos.length - 1));
  const photo = photos[current];
  const shownRevealed = revealed === undefined ? ownRevealed : revealed;
  const blurred = blur && photo !== undefined && shownRevealed !== photo.id;
  const preload = photos.length > 1 ? photos[(current + 1) % photos.length] : undefined;
  const Heading = headingLevel === 1 ? 'h1' : 'h2';

  function show(next: number) {
    setOwnIndex(next);
    setOwnRevealed(null);
    onIndexChange?.(next);
  }

  const facts = profileFacts({
    age: person.age === null ? null : tp('age', { age: person.age }),
    gender: person.gender ? tg(person.gender) : null,
    country: person.country ? countryName(person.country, locale) : null,
  });

  return (
    <article className={styles.view} aria-labelledby={headingId}>
      {photo ? (
        <div className={styles.frame} style={photoFrame(photo.width, photo.height)}>
          {/* Private image through this site's route (BFF): next/image can't fetch it. */}
          {/* oxlint-disable-next-line nextjs/no-img-element */}
          <img
            key={photo.id}
            src={`/${locale}/swipe/img/${photo.id}`}
            alt={t('photoAlt', { nickname: person.nickname, number: current + 1 })}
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
              onClick={() => {
                setOwnRevealed(photo.id);
                onReveal?.(photo.id);
              }}
            >
              {t('reveal')}
            </button>
          ) : null}
          {photos.length > 1 ? (
            <>
              <output className={styles.counter}>
                {t('photoCounter', { number: current + 1, count: photos.length })}
              </output>
              <button
                type="button"
                className={`${styles.step} ${styles.prev}`}
                onClick={() => show(stepPhoto(current, -1, photos.length))}
                aria-label={t('photoPrev')}
              >
                ‹
              </button>
              <button
                type="button"
                className={`${styles.step} ${styles.next}`}
                onClick={() => show(stepPhoto(current, 1, photos.length))}
                aria-label={t('photoNext')}
              >
                ›
              </button>
            </>
          ) : null}
          {person.lovesYou ? <span className={styles.lovesYou}>{t('lovesYou')}</span> : null}
        </div>
      ) : (
        <div className={styles.noPhotos}>
          <p>{tp('noPhotos')}</p>
          {person.lovesYou ? <span className={styles.lovesYouInline}>{t('lovesYou')}</span> : null}
        </div>
      )}
      <div className={styles.info}>
        <Heading id={headingId} className={styles.name}>
          {person.nickname}
          {person.verified ? <VerifiedBadge label={ts('verified')} /> : null}
        </Heading>
        {facts.length > 0 ? <p className={styles.facts}>{facts.join(' · ')}</p> : null}
        {person.bio ? <p className={styles.bio}>{person.bio}</p> : null}
        {person.interests.length > 0 ? (
          <ul className={styles.chips}>
            {person.interests.map((interest) => (
              <li key={interest}>{ti(interest)}</li>
            ))}
          </ul>
        ) : null}
      </div>
      {children}
    </article>
  );
}
