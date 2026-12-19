import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { resolveCruisingLocale } from '@/i18n/locale';
import styles from '@/components/cruising/Cruising.module.css';
import places from '@/components/cruising/CruisingPlaces.module.css';
import { CityTiles } from '@/components/cruising/CityTiles';
import { getCruisingPlaces } from '@/lib/api/cruising';
import { countryName, countryWords, placeHref } from '@/lib/cruising';
import { CITIES_PER_COUNTRY, sortPlaces, WIDE_FROM } from '@/lib/cruising-places';
import { webappMetadata } from '@/lib/webapp-seo';
import { fitDescription, fitTitle } from '@/lib/seo-text';
import { hasAdultLabel } from '@/lib/adult-label';
import { BRAND } from '@/lib/brand';
import adult from '@/components/adult/adult.module.css';

type PageProps = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Cruising.places' });
  const siteName = (await getTranslations({ locale, namespace: 'Cruising' }))('metaSuffix');
  return webappMetadata({
    app: 'cruising',
    locale,
    path: '/places',
    title: fitTitle([t('metaTitle')], BRAND.name),
    description: fitDescription([t('metaDescription')]),
    siteName,
    adult: hasAdultLabel('cruising', '/places'),
  });
}

/** Countries with spots, the biggest first, and in each its biggest cities. */
export default async function CruisingPlacesPage({ params }: PageProps) {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Cruising.places' });
  const countries = sortPlaces((await getCruisingPlaces()).countries, locale);

  return (
    <>
      <h1 className={adult.pageTitle}>{t('heading')}</h1>
      <p className={`${adult.muted} ${styles.pageLead}`}>{t('lead')}</p>
      {countries.length === 0 ? (
        <p>{t('empty')}</p>
      ) : (
        <ul className={places.countries}>
          {countries.map((country) => {
            const name = countryName(country.countryCode, locale);
            return (
              <li
                key={country.countryCode}
                className={`${places.country} ${
                  country.cities.length > WIDE_FROM ? places.countryWide : ''
                }`}
              >
                <h2 className={places.countryHead}>
                  <Link href={placeHref(country.countryCode)}>{name}</Link>
                  <span className={places.countryCount}>
                    {t('spots', { count: country.count })} ·{' '}
                    {t('cities', { count: country.cities.length })}
                  </span>
                </h2>
                <CityTiles
                  countryCode={country.countryCode}
                  cities={country.cities.slice(0, CITIES_PER_COUNTRY)}
                  spotsLabel={(count) => t('spots', { count })}
                />
                {country.cities.length > CITIES_PER_COUNTRY ? (
                  <p>
                    <Link href={placeHref(country.countryCode)} className={places.moreCities}>
                      {t('seeAllCities', {
                        count: country.cities.length,
                        ...countryWords(country.countryCode, locale),
                      })}
                    </Link>
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
