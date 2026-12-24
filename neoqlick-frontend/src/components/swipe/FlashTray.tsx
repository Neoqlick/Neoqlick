'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import type { FlashTrayData, LiveCard, TrayPerson } from '@/lib/api/swipe-social';
import { MAX_LIVE_FLASHES } from '@/lib/swipe-flash';
import styles from './Flash.module.css';
import { PhotoAvatar } from './PhotoAvatar';

type FlashTrayProps = {
  locale: string;
  tray: FlashTrayData;
  /** The id of the viewer's own first live Flash (the author mode opens on it), when they have one. */
  ownFlashId: string | null;
  /** The viewer's photo-blur switch: the circles' photos are blurred exactly as the deck's. */
  blur: boolean;
  /** `/<locale>` on the Swipe host, `/<locale>/swipe` elsewhere: where `flash/<id>` and `create` live. */
  base: string;
  /** The people who are live now (`GET /swipe/live`, read by the page): the same list, blocks and all. */
  lives?: LiveCard[];
  /** Reads the row again for a tab that comes back; a part it could not read is null. */
  refreshAction?: () => Promise<{
    tray: FlashTrayData | null;
    ownFlashId: string | null;
    lives: LiveCard[] | null;
  }>;
};

const NO_LIVES: LiveCard[] = [];

/** The first Flash the viewer has not seen of a person, or the oldest when all are seen. */
export function firstUnseenId(person: TrayPerson): string | null {
  const flashes = person.flashes;
  return (flashes.find((flash) => !flash.seen) ?? flashes[0])?.id ?? null;
}

/**
 * The row's circles from the tray and the Lives: the viewer's own Live, the others' Lives in the
 * list's order, then the Flash people who are not live. A person who is live and has Flashes is one
 * circle, the live one (matched by nickname, which is unique; the tray carries no id).
 */
export function rowOf(
  people: TrayPerson[],
  lives: LiveCard[],
): { own: LiveCard | null; lives: LiveCard[]; people: TrayPerson[] } {
  const own = lives.find((live) => live.mine) ?? null;
  const others = lives.filter((live) => !live.mine);
  const live = new Set(lives.map((item) => item.host.nickname.toLowerCase()));
  return {
    own,
    lives: others,
    people: people.filter((person) => !person.nickname || !live.has(person.nickname.toLowerCase())),
  };
}

/** The first circles are in view at load and load at once; the rest wait until scrolled to. */
const EAGER_CIRCLES = 5;
/** The ring's size less its 3 px of gradient and the avatar's own 2 px border on each side. */
const RING_AVATAR = 'calc(var(--ring) - 10px)';

/**
 * The tray above the deck: "Your Flash" first, then one circle per person.
 * Plain `<a>` links, so a viewer is ALWAYS a full page load (never a client navigation carrying the
 * deck's ad script, never prefetched). The server already ordered and capped the people. A return
 * by the browser's Back button (`pageshow` with `persisted`) asks the server for the page again, so
 * a ring is never stale. Nothing here shows an author id or a time of a view.
 */
export function FlashTray({
  locale,
  blur,
  base,
  refreshAction,
  tray: loadedTray,
  ownFlashId: loadedOwnFlashId,
  lives: loadedLives = NO_LIVES,
}: FlashTrayProps) {
  const t = useTranslations('Swipe.flash.tray');
  const tv = useTranslations('Swipe');
  const tl = useTranslations('Swipe.live');
  const router = useRouter();
  const loaded = { tray: loadedTray, ownFlashId: loadedOwnFlashId, lives: loadedLives };
  const [row, setRow] = useState(loaded);
  // The page came again from the server (`router.refresh()`): what it brings is the newest.
  const [seenTray, setSeenTray] = useState(loadedTray);
  if (seenTray !== loadedTray) {
    setSeenTray(loadedTray);
    setRow(loaded);
  }
  const { tray, ownFlashId, lives } = row;

  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) router.refresh();
    };
    // A tab that comes back to the screen reads the row again, so a Live that began or ended
    // meanwhile shows at once; there is no timer. Only the row: the cards, an open profile and a
    // half-written report stay, and with no network yet the row stays as it was.
    let gone = false;
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || !refreshAction) return;
      refreshAction().then(
        (fresh) => {
          if (gone) return;
          setRow((old) => ({
            tray: fresh.tray ?? old.tray,
            ownFlashId: fresh.tray ? fresh.ownFlashId : old.ownFlashId,
            lives: fresh.lives ?? old.lives,
          }));
        },
        () => undefined,
      );
    };
    window.addEventListener('pageshow', onPageShow);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      gone = true;
      window.removeEventListener('pageshow', onPageShow);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [router, refreshAction]);

  const { mine } = tray;
  const circles = rowOf(tray.people, lives);
  const ownLive = circles.own;
  const createHref = `${base}/create`;
  const hasOwn = mine.live > 0;
  const ownName = mine.nickname ?? t('member');
  const ownHref =
    hasOwn && ownFlashId ? `${base}/flash/${encodeURIComponent(ownFlashId)}` : createHref;

  return (
    <nav aria-label={t('label')} className={styles.circlesNav}>
      <ul className={styles.circlesList}>
        <li className={`${styles.circleItem} ${styles.circleOwn}`}>
          <a
            href={ownLive ? `${base}/live/go` : ownHref}
            className={`${styles.circleLink} ${
              ownLive ? styles.circleLive : hasOwn ? styles.circleNew : styles.circleSeen
            }`}
            aria-label={ownLive ? `${t('yoursLive')}, ${tl('liveBadge')}` : undefined}
          >
            <span className={styles.circleRing} aria-hidden="true">
              <span className={styles.circleAvatar}>
                <PhotoAvatar
                  locale={locale}
                  photoId={mine.photoId}
                  blur={blur}
                  name={ownName}
                  size={RING_AVATAR}
                />
              </span>
            </span>
            <span className={styles.circleName}>{ownLive ? t('yoursLive') : t('yours')}</span>
            {ownLive ? (
              <span className={styles.circleLiveTag}>{tl('liveBadge')}</span>
            ) : (
              <span className={styles.circleMeta}>{hasOwn ? t('live') : t('add')}</span>
            )}
          </a>
          {hasOwn && mine.live < MAX_LIVE_FLASHES ? (
            <a href={createHref} className={styles.circlePlus} aria-label={t('add')}>
              <span className={styles.circlePlusMark} aria-hidden="true">
                +
              </span>
            </a>
          ) : null}
          {!hasOwn ? (
            <span className={`${styles.circlePlus} ${styles.circlePlusStatic}`} aria-hidden="true">
              <span className={styles.circlePlusMark}>+</span>
            </span>
          ) : null}
        </li>
        {circles.lives.map((live, index) => (
          <li key={live.id} className={styles.circleItem}>
            <a
              href={`${base}/live/${encodeURIComponent(live.id)}`}
              className={`${styles.circleLink} ${styles.circleLive}`}
              aria-label={tl('ringLabel', { name: live.host.nickname })}
            >
              <span className={styles.circleRing} aria-hidden="true">
                <span className={styles.circleAvatar}>
                  <PhotoAvatar
                    locale={locale}
                    photoId={live.host.photoId}
                    blur={blur}
                    name={live.host.nickname}
                    size={RING_AVATAR}
                    lazy={index + 1 >= EAGER_CIRCLES}
                  />
                </span>
              </span>
              <span className={styles.circleName} aria-hidden="true">
                <span className={styles.circleNameText}>{live.host.nickname}</span>
                {live.host.verified ? <VerifiedBadge label={tv('verified')} /> : null}
              </span>
              <span className={styles.circleLiveTag} aria-hidden="true">
                {tl('liveBadge')}
              </span>
            </a>
          </li>
        ))}
        {circles.people.map((person, index) => {
          const id = firstUnseenId(person);
          if (!id) return null;
          const name = person.nickname ?? t('member');
          const unseen = person.unseen > 0;
          const once = person.flashes.some((flash) => flash.once);
          return (
            <li key={person.flashes[0]!.id} className={styles.circleItem}>
              <a
                href={`${base}/flash/${encodeURIComponent(id)}`}
                className={`${styles.circleLink} ${unseen ? styles.circleNew : styles.circleSeen}`}
              >
                <span className={styles.circleRing} aria-hidden="true">
                  <span className={styles.circleAvatar}>
                    <PhotoAvatar
                      locale={locale}
                      photoId={person.photoId}
                      blur={blur}
                      name={name}
                      size={RING_AVATAR}
                      lazy={index + 1 >= EAGER_CIRCLES}
                    />
                  </span>
                </span>
                <span className={styles.circleName}>
                  <span className={styles.circleNameText}>{name}</span>
                  {person.verified ? <VerifiedBadge label={tv('verified')} /> : null}
                </span>
                <span className={styles.circleMeta}>
                  {unseen ? t('new') : t('seen')}
                  {person.fromMatch ? ` · ${t('match')}` : ''}
                  {once ? ` · ${t('once')}` : ''}
                </span>
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
