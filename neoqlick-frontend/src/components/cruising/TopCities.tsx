import { getTranslations } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import type { AppLocale } from '@/i18n/routing';
import { getPortalPlaces } from '@/lib/api/cruising';
import { placeHref } from '@/lib/cruising';
import { topCities } from '@/lib/portal-cities';
import styles from './TopCities.module.css';

/**
 * The portal's "Cities" block on Cruising's own pages (its home and the map): the cities of the
 * sitemap's rule (indexed ones only, the most places first), each a plain text link to the city's
 * page, and one to all the places. The words are the portal's. Nothing is drawn when no city
 * qualifies or the API doesn't answer (a hard 2 s, then paused), so a page never depends on it.
 */
export async function TopCities({ locale, id }: { locale: AppLocale; id: string }) {
  const cities = topCities(await getPortalPlaces(), locale);
  if (cities.length === 0) return null;
  const t = await getTranslations({ locale, namespace: 'Neoqlick.cities' });
  return (
    <section className={styles.section} aria-labelledby={id} data-top-cities>
      <h2 id={id} className={styles.title}>
        {t('title')}
      </h2>
      <p className={styles.lead}>{t('lead')}</p>
      <ul className={styles.list}>
        {cities.map((c) => (
          <li key={`${c.countryCode}/${c.citySlug}`}>
            <Link className={styles.link} href={placeHref(c.countryCode, c.citySlug)}>
              <span>{t('link', { city: c.city })}</span>
              <span className={styles.count}>
                <span className="visually-hidden"> (</span>
                {t('count', { count: c.count })}
                <span className="visually-hidden">)</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
      <p className={styles.all}>
        <Link href="/cruising/places">{t('all')} →</Link>
      </p>
    </section>
  );
}
