'use client';

import { useTranslations } from 'next-intl';
import { useEffect, type CSSProperties } from 'react';
import type { FlashPlace } from '@/lib/swipe-places';
import styles from './PlaceTarget.module.css';

type PlaceTargetProps = {
  place: FlashPlace;
  /** The place page's address from this Flash, or null for a plain label (it has no page). */
  href: string | null;
  /** The link has or lost the keyboard focus: the Flash waits while a person reaches for it. */
  onFocusChange: (focused: boolean) => void;
};

/**
 * What the Location sticker adds to the viewer: the picture already shows the pill (it is in the
 * overlay), so this lays an invisible link over its box, at least 44 px each way around the same
 * centre, named "Place: name". A label has no page: no link and no tab stop, and a screen reader
 * still hears its text, hidden. A press on the link belongs to it: the viewer's gestures skip `a`,
 * so it never goes to the next Flash.
 */
export function PlaceTarget({ place, href, onFocusChange }: PlaceTargetProps) {
  const t = useTranslations('Swipe.flash.viewer');
  // A link that goes away with the focus on it sends no blur: the Flash must not stay waiting.
  useEffect(() => () => onFocusChange(false), [onFocusChange]);
  if (!href) {
    return (
      <span className="visually-hidden" data-place-label>
        {t('placeLink', { name: place.name })}
      </span>
    );
  }
  const style = {
    '--place-x': `${place.x * 100}%`,
    '--place-y': `${place.y * 100}%`,
    '--place-w': `${place.w * 100}%`,
    '--place-h': `${place.h * 100}%`,
    '--place-rot': `${place.rot}turn`,
  } as CSSProperties;
  return (
    <a
      className={styles.target}
      style={style}
      href={href}
      data-place-target
      aria-label={t('placeLink', { name: place.name })}
      onFocus={() => onFocusChange(true)}
      onBlur={() => onFocusChange(false)}
    />
  );
}
