'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, type CSSProperties, type PointerEvent } from 'react';
import type { FlashPlace } from '@/lib/swipe-places';
import styles from './PlaceTarget.module.css';

type PlaceTargetProps = {
  place: FlashPlace;
  /** The place page's address from this Flash, or null for a plain label (it has none). */
  href: string | null;
  /**
   * The Flash waits while a person is on the link: a press that may become a visit, the keyboard
   * focus, and the time the page takes to load after the tap (the viewer ends it after 30 s).
   */
  onHold: (held: boolean) => void;
};

/** A press that opens the page in this tab: the main button with no modifier. */
const opensHere = (event: PointerEvent<HTMLAnchorElement>) =>
  event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;

/**
 * What the Location sticker adds to the viewer: the picture already shows the pill (it is in the
 * overlay), so this lays an invisible link over its box, at least 44 px each way around the same
 * centre, named "Place: name". A label has no page: no link and no tab stop, and a screen reader
 * still hears its text, hidden. A press on the link belongs to it: the viewer's gestures skip `a`,
 * so it never goes to the next Flash. A phone gives no focus to a tap, so the hold starts with the
 * press itself: it goes on after the tap while the page loads, and ends if the finger slides off or
 * the touch is cancelled (then no visit follows).
 */
export function PlaceTarget({ place, href, onHold }: PlaceTargetProps) {
  const t = useTranslations('Swipe.flash.viewer');
  // The viewer owns the hold and its 30 s limit: this link only says when a press, a focus or a tap
  // starts one, and when a press or a focus ends. Nothing is remembered of what was said last, so
  // a press after the limit holds again.
  const pressed = useRef(false);
  const lifted = useRef(false);
  const focused = useRef(false);
  const say = () => onHold(pressed.current || focused.current);
  // A link that goes away while it holds sends no blur or release: the Flash must not stay waiting.
  useEffect(() => () => onHold(false), [onHold]);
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
      onPointerDown={(event) => {
        lifted.current = false;
        if (!opensHere(event)) return;
        pressed.current = true;
        say();
      }}
      onPointerUp={() => {
        lifted.current = true;
      }}
      // WebKit sends a leave after the lift and before the click, and no focus: a leave after a lift
      // is the end of a tap, not a finger sliding off.
      onPointerLeave={() => {
        if (lifted.current) return;
        pressed.current = false;
        say();
      }}
      onPointerCancel={() => {
        lifted.current = false;
        pressed.current = false;
        say();
      }}
      // The tap itself: the page is loading, so the Flash waits (for the viewer's 30 s at most).
      onClick={(event) => {
        if (
          event.button !== 0 ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          event.altKey
        ) {
          return;
        }
        pressed.current = false;
        onHold(true);
      }}
      onFocus={() => {
        focused.current = true;
        say();
      }}
      onBlur={() => {
        focused.current = false;
        say();
      }}
    />
  );
}
