'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import type { FlashTrayData, TrayPerson } from '@/lib/api/swipe-social';
import { MAX_LIVE_FLASHES } from '@/lib/swipe-flash';
import styles from './Flash.module.css';

type FlashTrayProps = {
  locale: string;
  tray: FlashTrayData;
  /** The id of the viewer's own first live Flash (the author mode opens on it), when they have one. */
  ownFlashId: string | null;
  /** The viewer's photo-blur switch: the circles' photos are blurred exactly as the deck's. */
  blur: boolean;
  /** `/<locale>` on the Swipe host, `/<locale>/swipe` elsewhere: where `flash/<id>` and `create` live. */
  base: string;
};

/** The first Flash the viewer has not seen of a person, or the oldest when all are seen. */
export function firstUnseenId(person: TrayPerson): string | null {
  const flashes = person.flashes;
  return (flashes.find((flash) => !flash.seen) ?? flashes[0])?.id ?? null;
}

/** The first circles are in view at load and load at once; the rest wait until scrolled to. */
const EAGER_CIRCLES = 5;

function Avatar({
  locale,
  photoId,
  blur,
  name,
  lazy,
}: {
  locale: string;
  photoId: string | null;
  blur: boolean;
  name: string;
  lazy: boolean;
}) {
  const [failed, setFailed] = useState(false);
  if (photoId && !failed) {
    return (
      // oxlint-disable-next-line nextjs/no-img-element -- private Swipe photo through the BFF route
      <img
        src={`/${locale}/swipe/img/${photoId}`}
        alt=""
        loading={lazy ? 'lazy' : 'eager'}
        draggable={false}
        className={`${styles.circleImg} ${blur ? styles.circleBlur : ''}`}
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <span className={styles.circleInitial} aria-hidden="true">
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}

/**
 * The tray above the deck: "Your Flash" first, then one circle per person (6.2.1.18, rules 1 to 6).
 * Plain `<a>` links, so a viewer is ALWAYS a full page load (never a client navigation carrying the
 * deck's ad script, never prefetched). The server already ordered and capped the people. A return
 * by the browser's Back button (`pageshow` with `persisted`) asks the server for the page again, so
 * a ring is never stale. Nothing here shows an author id or a time of a view.
 */
export function FlashTray({ locale, tray, ownFlashId, blur, base }: FlashTrayProps) {
  const t = useTranslations('Swipe.flash.tray');
  const tv = useTranslations('Swipe');
  const router = useRouter();

  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) router.refresh();
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, [router]);

  const { mine, people } = tray;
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
            href={ownHref}
            className={`${styles.circleLink} ${hasOwn ? styles.circleNew : styles.circleSeen}`}
          >
            <span className={styles.circleRing} aria-hidden="true">
              <span className={styles.circleAvatar}>
                <Avatar
                  locale={locale}
                  photoId={mine.photoId}
                  blur={blur}
                  name={ownName}
                  lazy={false}
                />
              </span>
            </span>
            <span className={styles.circleName}>{t('yours')}</span>
            <span className={styles.circleMeta}>{hasOwn ? t('live') : t('add')}</span>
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
        {people.map((person, index) => {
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
                    <Avatar
                      locale={locale}
                      photoId={person.photoId}
                      blur={blur}
                      name={name}
                      lazy={index + 1 >= EAGER_CIRCLES}
                    />
                  </span>
                </span>
                <span className={styles.circleName}>
                  {name}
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
