import { getTranslations } from 'next-intl/server';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import type { SiteLocale } from '@/i18n/routing';
import type { FlashCircle } from '@/lib/api/swipe-social';
import { requestWebapp } from '@/lib/webapp-request';
import styles from './Flash.module.css';

type FlashCirclesProps = {
  locale: SiteLocale;
  circles: FlashCircle[];
};

/**
 * The horizontal row of Flash circles above the deck (architecture 6.2.1.13 & 10.8).
 * Plain `<a>` links so opening a viewer is ALWAYS a full page load (never client navigation
 * carrying the deck's ad script, and never prefetched). Hidden when empty.
 */
export async function FlashCircles({ locale, circles }: FlashCirclesProps) {
  if (circles.length === 0) return null;
  const t = await getTranslations({ locale, namespace: 'Swipe.flash.circles' });
  const tv = await getTranslations({ locale, namespace: 'Swipe' });
  const onSwipeHost = (await requestWebapp()) === 'swipe';
  const hrefFor = (id: string) =>
    onSwipeHost ? `/${locale}/flash/${id}` : `/${locale}/swipe/flash/${id}`;

  return (
    <nav aria-label={t('label')} className={styles.circlesNav}>
      <ul className={styles.circlesList}>
        {circles.map((circle) => {
          const name = circle.nickname ?? t('member');
          const initial = name.slice(0, 1).toUpperCase();
          return (
            <li key={circle.id} className={styles.circleItem}>
              <a
                href={hrefFor(circle.id)}
                className={`${styles.circleLink} ${circle.seen ? styles.circleSeen : styles.circleNew}`}
              >
                <span className={styles.circleRing} aria-hidden="true">
                  <span className={styles.circleAvatar}>{initial}</span>
                </span>
                <span className={styles.circleName}>
                  {name}
                  {circle.verified ? <VerifiedBadge label={tv('verified')} /> : null}
                </span>
                <span className={styles.circleMeta}>
                  {circle.seen ? t('seen') : t('new')}
                  {circle.fromMatch ? ` · ${t('match')}` : ''}
                  {circle.once ? ` · ${t('once')}` : ''}
                </span>
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
