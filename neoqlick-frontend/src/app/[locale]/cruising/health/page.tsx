import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import cruising from '@/components/cruising/Cruising.module.css';
import styles from '@/components/cruising/CruisingSafety.module.css';
import { HealthCentersMap } from '@/components/cruising/HealthCentersMap';
import { resolveCruisingLocale } from '@/i18n/locale';
import { getHealthCenterPlaces, listHealthCenters } from '@/lib/api/cruising-safety';
import { getSatelliteConfig } from '@/lib/api/cruising-map';
import { indexedOnly } from '@/lib/city-data';
import { getCruisingPlaces } from '@/lib/api/cruising';
import { countryName, placeHref } from '@/lib/cruising';
import { Link } from '@/i18n/navigation';
import { EmptyState } from '@/components/ui/EmptyState';
import { healthCityPath, isHealthCityIndexed } from '@/lib/health-city';
import { boundsOf } from '@/lib/cruising-map';
import { satelliteBox } from '@/lib/cruising-satellite';
import { requestWebapp } from '@/lib/webapp-request';
import { groupCenters, healthAnchor, type HealthCenter } from '@/lib/cruising-safety';
import { webappMetadata } from '@/lib/webapp-seo';
import { fitDescription, fitTitle } from '@/lib/seo-text';
import { BRAND } from '@/lib/brand';
import adult from '@/components/adult/adult.module.css';

type PageProps = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'CruisingHealthCenters' });
  // Testing centres are health information, not explicit content: no `rating: adult`.
  return webappMetadata({
    app: 'cruising',
    locale,
    path: '/health',
    title: fitTitle([t('metaTitle')], BRAND.name),
    description: fitDescription([t('metaDescription')]),
  });
}

/**
 * Where to get tested: the team's testing centres on a map and listed by country and
 * city. Public and indexed: no personal data is involved.
 */
export default async function CruisingHealthPage({ params }: PageProps) {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'CruisingHealthCenters' });
  let centers: HealthCenter[] = [];
  let groups: ReturnType<typeof groupCenters> = [];
  let failed = false;
  // The cities that have a page of their own, to link back to it; none when the list can't be read.
  let pages = new Set<string>();
  try {
    const [items, places, cityPages] = await Promise.all([
      listHealthCenters(),
      getHealthCenterPlaces(),
      getCruisingPlaces().catch(() => null),
    ]);
    pages = new Set(
      (cityPages?.countries ?? []).flatMap((country) =>
        indexedOnly(country.cities).map((city) => `${country.countryCode}/${city.citySlug}`),
      ),
    );
    centers = items;
    groups = groupCenters(items, places);
  } catch {
    failed = true;
  }

  const features = (center: HealthCenter) =>
    [
      center.free ? t('free') : null,
      center.anonymous ? t('anonymous') : null,
      center.rapid ? t('rapid') : null,
    ].filter((value): value is string => value !== null);

  return (
    <>
      <h1 className={adult.pageTitle}>{t('title')}</h1>
      <p className={`${adult.muted} ${cruising.pageLead}`}>{t('lead')}</p>
      {failed ? (
        <EmptyState title={t('loadError')} />
      ) : centers.length === 0 ? (
        <EmptyState title={t('empty')} />
      ) : (
        <>
          <HealthCentersMap
            centers={centers}
            label={t('mapLabel')}
            satellite={await getSatelliteConfig(
              locale,
              (await requestWebapp()) === 'cruising',
              satelliteBox(boundsOf(centers)),
            )}
          />
          <nav aria-label={t('jumpLabel')}>
            <ul className={styles.jump}>
              {groups.map((group) => (
                <li key={group.countryCode}>
                  <a href={`#${healthAnchor(group.countryCode)}`} className={adult.inlineLink}>
                    {countryName(group.countryCode, locale)}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
          {groups.map((group) => (
            <section
              key={group.countryCode}
              id={healthAnchor(group.countryCode)}
              aria-labelledby={`${healthAnchor(group.countryCode)}-title`}
            >
              <h2 id={`${healthAnchor(group.countryCode)}-title`} className={styles.countryTitle}>
                {countryName(group.countryCode, locale)}
              </h2>
              {group.cities.map((city) => (
                <section
                  key={city.citySlug}
                  id={healthAnchor(group.countryCode, city.citySlug)}
                  aria-label={city.city}
                >
                  <h3 className={styles.cityTitle}>
                    {city.city}{' '}
                    <span className={cruising.muted}>
                      ({t('count', { count: city.items.length })})
                    </span>
                  </h3>
                  {isHealthCityIndexed(city.items.length) ? (
                    <p>
                      <Link
                        href={`/cruising${healthCityPath(group.countryCode, city.citySlug)}`}
                        className={`${adult.inlineLink} link-alone`}
                      >
                        {t('cityGuide', { city: city.city })}
                      </Link>
                    </p>
                  ) : null}
                  {pages.has(`${group.countryCode}/${city.citySlug}`) ? (
                    <p>
                      <Link
                        href={placeHref(group.countryCode, city.citySlug)}
                        className={`${adult.inlineLink} link-alone`}
                      >
                        {t('cityPage', { city: city.city })}
                      </Link>
                    </p>
                  ) : null}
                  <ul className={styles.centerList}>
                    {city.items.map((center) => (
                      <li key={center.id} className={styles.centerCard}>
                        <h4>{center.name}</h4>
                        <p>{center.address}</p>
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
                          <p>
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
                          <p>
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
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </section>
          ))}
        </>
      )}
      <p className={cruising.muted}>{t('note')}</p>
    </>
  );
}
