'use client';

import { useTranslations } from 'next-intl';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import type { TrayPerson } from '@/lib/api/swipe-social';
import { firstUnseenId } from './FlashTray';
import styles from './Flash.module.css';
import { PhotoAvatar } from './PhotoAvatar';

type PlacePeopleProps = {
  locale: string;
  /** Exactly what the API sent: the people whose Flashes this viewer may see at the place. */
  people: TrayPerson[];
  blur: boolean;
  /** `/<locale>` on the Swipe host, `/<locale>/swipe` elsewhere. */
  base: string;
};

const RING_AVATAR = 'calc(var(--ring) - 10px)';

/**
 * The people who have a Flash at a place, as the tray's circles: a photo, the unseen ring and the
 * name, each a plain link that opens the viewer (a full page load) at their first Flash. The page
 * shows what the API sent and adds nothing: it never looks for more, and it says nothing of any
 * Flash it was not given.
 */
export function PlacePeople({ locale, people, blur, base }: PlacePeopleProps) {
  const t = useTranslations('Swipe.flash.tray');
  const tv = useTranslations('Swipe');
  const tp = useTranslations('Swipe.place');
  const circles = people.filter((person) => firstUnseenId(person));
  if (circles.length === 0) return <p>{tp('nobody')}</p>;
  return (
    <nav aria-label={tp('people')} className={styles.circlesNav}>
      <ul className={styles.circlesList}>
        {circles.map((person, index) => {
          const id = firstUnseenId(person)!;
          const name = person.nickname ?? t('member');
          const unseen = person.unseen > 0;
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
                      lazy={index >= 5}
                    />
                  </span>
                </span>
                <span className={styles.circleName}>
                  <span className={styles.circleNameText}>{name}</span>
                  {person.verified ? <VerifiedBadge label={tv('verified')} /> : null}
                </span>
                <span className={styles.circleMeta}>{unseen ? t('new') : t('seen')}</span>
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
