import { getTranslations } from 'next-intl/server';
import type { AppLocale } from '@/i18n/routing';
import { getPortalPlaces } from '@/lib/api/cruising';
import { placeHref } from '@/lib/cruising';
import { topCities } from '@/lib/portal-cities';
import { webappUrl } from '@/lib/webapp-seo';
import styles from './neoqlick.module.css';

/**
 * The portal's "Cities" block (architecture 10.7): the cities with the most places, each a plain
 * link to its page on Cruising's host (another host: no prefetch). Nothing is rendered when the
 * API has no city or doesn't answer, so the page never depends on it.
 */
export async function PortalCities({ locale }: { locale: AppLocale }) {
  const cities = topCities(await getPortalPlaces(), locale);
  if (cities.length === 0) return null;
  const t = await getTranslations({ locale, namespace: 'Neoqlick.cities' });
  // Cruising's places paths on its host omit the app's name (`/es/places/es/madrid`).
  const path = (countryCode: string, slug?: string) =>
    placeHref(countryCode, slug).replace(/^\/cruising/, '');

  return (
    <section className={styles.section} aria-labelledby="portal-cities">
      <div className={styles.wrap}>
        <p className={styles.sectionEyebrow}>{t('eyebrow')}</p>
        <h2 id="portal-cities" className={styles.sectionTitle}>
          {t('title')}
        </h2>
        <p className={styles.citiesLead}>{t('lead')}</p>
        <ul className={styles.cities}>
          {cities.map((c) => (
            <li key={`${c.countryCode}/${c.citySlug}`}>
              <a
                className={styles.cityLink}
                href={webappUrl('cruising', locale, path(c.countryCode, c.citySlug))}
              >
                <span>{t('link', { city: c.city })}</span>
                <span className={styles.cityCount}>
                  <span className="visually-hidden"> (</span>
                  {t('count', { count: c.count })}
                  <span className="visually-hidden">)</span>
                </span>
              </a>
            </li>
          ))}
        </ul>
        <p className={styles.citiesAll}>
          <a className={styles.allLink} href={webappUrl('cruising', locale, '/places')}>
            {t('all')} →
          </a>
        </p>
      </div>
    </section>
  );
}
