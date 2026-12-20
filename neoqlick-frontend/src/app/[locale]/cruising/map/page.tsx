import type { Metadata } from 'next';
import { Suspense } from 'react';
import { getTranslations } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { resolveCruisingLocale } from '@/i18n/locale';
import { CruisingMap } from '@/components/cruising/CruisingMap';
import { TopCities } from '@/components/cruising/TopCities';
import { OnboardingTour } from '@/components/cruising/OnboardingTour';
import { getCruisingOverview, getCruisingStatus, type CruisingStatus } from '@/lib/api/cruising';
import { getSatelliteConfig } from '@/lib/api/cruising-map';
import { getCurrentUser } from '@/lib/auth/session';
import { alertsEndpoint } from '@/lib/cruising-community';
import { boundsOf } from '@/lib/cruising-map';
import { suggestionsBbox } from '@/lib/cruising-stats';
import {
  activeEndpoint,
  cruisingPath,
  parseMapView,
  searchEndpoint,
  spotsEndpoint,
} from '@/lib/cruising';
import { firstParam } from '@/lib/format';
import { requestWebapp } from '@/lib/webapp-request';
import { webappMetadata } from '@/lib/webapp-seo';
import { fitDescription, fitTitle } from '@/lib/seo-text';
import { BRAND } from '@/lib/brand';
import styles from '@/components/cruising/Cruising.module.css';
import adult from '@/components/adult/adult.module.css';

type PageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{
    lat?: string | string[];
    lng?: string | string[];
    zoom?: string | string[];
  }>;
};

export async function generateMetadata({ params }: Pick<PageProps, 'params'>): Promise<Metadata> {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Cruising.map' });
  // The view in the address (?lat=&lng=) is the same page.
  return webappMetadata({
    app: 'cruising',
    locale,
    path: '/map',
    title: fitTitle([t('metaTitle')], BRAND.name),
    description: fitDescription([t('metaDescription')]),
  });
}

/** The world map of spots (Leaflet, loaded in the browser): spots in view, popups, proposals. */
export default async function CruisingMapPage({ params, searchParams }: PageProps) {
  const locale = resolveCruisingLocale((await params).locale);
  const query = await searchParams;
  const t = await getTranslations({ locale, namespace: 'Cruising.map' });
  const onHost = (await requestWebapp()) === 'cruising';
  const asked = parseMapView({
    lat: firstParam(query.lat),
    lng: firstParam(query.lng),
    zoom: firstParam(query.zoom),
  });
  // Without a view in the address the map opens on the places there are: their box is worked out
  // here, so it is fitted before the first tile is asked for (a stored view of the tab wins in the
  // browser). The call starts now and is awaited after the session and status calls it runs beside.
  const overview = asked.located ? null : getCruisingOverview();
  // The map token of the Map / Satellite toggle (null draws no toggle); asked beside the rest.
  const satellite = getSatelliteConfig(locale, onHost);
  // "Active now" is only for members who have entered; signed out, nothing about
  // presence is asked for.
  let entered = false;
  let status: CruisingStatus | null = null;
  if (await getCurrentUser()) {
    try {
      status = await getCruisingStatus();
      entered = status.onboarded;
    } catch {
      // The map is public: it still works without Cruising's state.
    }
  }

  // More than 500 spots: the box of those that came is not the box of all of them, so the world.
  const live = await overview;
  const initial = asked.located
    ? asked
    : { ...asked, bounds: live && !live.truncated ? boundsOf(live.items) : null };

  return (
    <>
      {/* The map is the page: a one-line header, the how-to folded away under "How it works". */}
      <div className={styles.mapHead}>
        <h1 className={styles.mapTitle}>{t('title')}</h1>
        <details className={styles.mapHelp}>
          <summary>{t('help')}</summary>
          <p>
            {t('lead')}{' '}
            <Link href="/cruising/rules" className={adult.inlineLink}>
              {t('rulesLink')}
            </Link>
          </p>
        </details>
      </div>
      {/* The tour, floating over the map, until finished or skipped. */}
      {status?.onboarded && status.onboardingDone === false ? (
        <OnboardingTour locale={locale} status={status} near={suggestionsBbox(initial)} />
      ) : null}
      <CruisingMap
        endpoint={spotsEndpoint(locale, onHost)}
        searchEndpoint={searchEndpoint(locale, onHost)}
        activeEndpoint={entered ? activeEndpoint(locale, onHost) : null}
        alertsEndpoint={entered ? alertsEndpoint(locale, onHost) : null}
        spotBase={cruisingPath(locale, '/spots/', onHost)}
        proposeBase={cruisingPath(locale, '/new', onHost)}
        initial={initial}
        satellite={await satellite}
      />
      <div className={styles.mapCities}>
        <Suspense fallback={null}>
          <TopCities locale={locale} id="map-top-cities" />
        </Suspense>
      </div>
    </>
  );
}
