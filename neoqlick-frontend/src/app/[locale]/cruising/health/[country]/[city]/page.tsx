import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { cache } from 'react';
import adult from '@/components/adult/adult.module.css';
import cruising from '@/components/cruising/Cruising.module.css';
import styles from '@/components/cruising/CruisingSafety.module.css';
import { Breadcrumb } from '@/components/seo/Breadcrumb';
import { JsonLd } from '@/components/seo/JsonLd';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Link } from '@/i18n/navigation';
import { resolveCruisingLocale } from '@/i18n/locale';
import { getCruisingPlaces } from '@/lib/api/cruising';
import { listCityHealthCenters } from '@/lib/api/cruising-safety';
import { BRAND } from '@/lib/brand';
import { centersInCity, indexedOnly } from '@/lib/city-data';
import { countryFromParam, countryName, placeHref, SLUG } from '@/lib/cruising';
import type { HealthCenter } from '@/lib/cruising-safety';
import { env } from '@/lib/env';
import { healthCityPath, healthCityRobots, isHealthCityIndexed } from '@/lib/health-city';
import { fitDescription, fitTitle } from '@/lib/seo-text';
import { healthCityJsonLd } from '@/lib/structured-data';
import { trailCrumbs, trailItems, type TrailStep } from '@/lib/cruising-trail';
import { webappMetadata, webappMissingMetadata, webappUrl } from '@/lib/webapp-seo';

type PageProps = { params: Promise<{ locale: string; country: string; city: string }> };

/** The testing centres of a city (the API's exact filter, checked again), or null when it has none. */
const loadCity = cache(async (countryParam: string, citySlug: string) => {
  const code = countryFromParam(countryParam);
  if (!code || !SLUG.test(citySlug)) return null;
  const centers = centersInCity(await listCityHealthCenters(code, citySlug), code, citySlug);
  const first = centers[0];
  return first ? { code, citySlug, city: first.city, centers } : null;
});

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale: rawLocale, country: countryParam, city: citySlug } = await params;
  const locale = resolveCruisingLocale(rawLocale);
  const found = await loadCity(countryParam, citySlug);
  // A city with no centre is a 404: no address or card of its own (the page says so).
  if (!found) {
    const missing = await getTranslations({ locale, namespace: 'NotFound' });
    return webappMissingMetadata(missing('metaTitle'));
  }
  const t = await getTranslations({ locale, namespace: 'CruisingHealthCenters' });
  const values = { city: found.city, count: found.centers.length };
  // Below the threshold the page stays open but is not indexed; its canonical does not change.
  return webappMetadata({
    app: 'cruising',
    locale,
    path: healthCityPath(found.code, found.citySlug),
    title: fitTitle([t('cityMetaTitle', values), t('cityMetaTitleShort', values)], BRAND.name),
    description: fitDescription([
      t('cityMetaDescription', values),
      t('cityMetaDescriptionShort', values),
    ]),
    ...healthCityRobots(found.centers.length),
  });
}

/** Whether the city's Cruising page is indexed (the link to it is worth following); false when unknown. */
async function cityPageIndexed(code: string, citySlug: string): Promise<boolean> {
  try {
    const country = (await getCruisingPlaces()).countries.find((c) => c.countryCode === code);
    return indexedOnly(country?.cities ?? []).some((city) => city.citySlug === citySlug);
  } catch {
    return false;
  }
}

const GUIDANCE = ['Test', 'Prep', 'Pep', 'Treat'] as const;

/**
 * Where to get tested in one city: its testing centres and a short guide that is the same in
 * every city. Public and indexed from `MIN_HEALTH_CITY_CENTERS` centres.
 */
export default async function CruisingHealthCityPage({ params }: PageProps) {
  const { locale: rawLocale, country: countryParam, city: citySlug } = await params;
  const locale = resolveCruisingLocale(rawLocale);
  const found = await loadCity(countryParam, citySlug);
  if (!found) notFound();
  const t = await getTranslations({ locale, namespace: 'CruisingHealthCenters' });
  const { code, city, centers } = found;
  const indexed = isHealthCityIndexed(centers.length);
  const country = countryName(code, locale);
  const linkCity = await cityPageIndexed(code, found.citySlug);
  const url = (path: string) => webappUrl('cruising', locale, path);
  const trail: TrailStep[] = [
    { name: t('trailHealth'), path: '/health' },
    { name: city, path: healthCityPath(code, found.citySlug) },
  ];
  const features = (center: HealthCenter) =>
    [
      center.free ? t('free') : null,
      center.anonymous ? t('anonymous') : null,
      center.rapid ? t('rapid') : null,
    ].filter((value): value is string => value !== null);

  return (
    <>
      {indexed ? (
        <JsonLd
          data={healthCityJsonLd({
            site: env.SITE_URL,
            url: url(healthCityPath(code, found.citySlug)),
            locale,
            name: t('cityTitle', { city }),
            description: t('cityMetaDescriptionShort', { city }),
            organization: BRAND.name,
            crumbs: trailCrumbs(trail, url),
          })}
        />
      ) : null}
      <Breadcrumb label={t('breadcrumb')} items={trailItems(trail)} />
      <h1 className={adult.pageTitle}>{t('cityTitle', { city })}</h1>
      <p className={`${adult.muted} ${cruising.pageLead}`}>
        {t('cityLead', { count: centers.length, city, country })}
      </p>
      <section aria-labelledby="health-city-centers">
        <h2 id="health-city-centers" className={styles.cityTitle}>
          {t('centersTitle', { city })}
        </h2>
        <ul className={styles.centerList}>
          {centers.map((center) => (
            <Card as="li" key={center.id} bordered>
              <h3 className={styles.cardTitle}>{center.name}</h3>
              <p className={styles.cardLine}>{center.address}</p>
              {features(center).length > 0 ? (
                <ul className={cruising.tags} aria-label={t('features')}>
                  {features(center).map((feature) => (
                    <li key={feature} className={cruising.tag}>
                      {feature}
                    </li>
                  ))}
                </ul>
              ) : null}
              {center.phone ? (
                <p className={styles.cardLine}>
                  {t('phone')}{' '}
                  <a
                    href={`tel:${center.phone.replace(/[^\d+]/g, '')}`}
                    className={adult.inlineLink}
                  >
                    {center.phone}
                  </a>
                </p>
              ) : null}
              {center.url ? (
                <p className={styles.cardLine}>
                  {t('website')}{' '}
                  <a
                    href={center.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={adult.inlineLink}
                  >
                    {new URL(center.url).hostname}
                  </a>
                </p>
              ) : null}
            </Card>
          ))}
        </ul>
      </section>
      <section aria-labelledby="health-city-guide">
        <h2 id="health-city-guide" className={styles.cityTitle}>
          {t('guidanceTitle')}
        </h2>
        {GUIDANCE.map((key) => (
          <div key={key} className={styles.guideItem}>
            <h3>{t(`guidance${key}Title`)}</h3>
            <p>{t(`guidance${key}Text`)}</p>
          </div>
        ))}
        <p className={cruising.muted}>{t('guidanceNote')}</p>
      </section>
      {linkCity ? (
        <p>
          <Button href={placeHref(code, found.citySlug)}>{t('cityPage', { city })}</Button>
        </p>
      ) : null}
      <p>
        <Link href="/cruising/health" className={`${adult.inlineLink} link-alone`}>
          {t('allCenters')}
        </Link>
      </p>
      <p className={cruising.muted}>{t('note')}</p>
    </>
  );
}
