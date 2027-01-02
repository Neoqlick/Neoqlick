import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { cache } from 'react';
import { Link } from '@/i18n/navigation';
import { resolveCruisingLocale } from '@/i18n/locale';
import { cleanCursor } from '@/lib/api/paging';
import { CityCommunity } from '@/components/cruising/CityCommunity';
import { CityMap } from '@/components/cruising/CityMap';
import {
  CityBlock,
  CityChips,
  CityFaq,
  CityIntro,
  CityNotes,
  cityContentStyles,
} from '@/components/cruising/CityContent';
import { CityCenters, CitySummary } from '@/components/cruising/CityData';
import { JsonLd } from '@/components/seo/JsonLd';
import { cityContent } from '@/content/cities';
import {
  cityRobots,
  faqJsonLd,
  isCityPageIndexed,
  relatedCities,
  showsCityContent,
} from '@/lib/city-content';
import {
  CITY_CENTERS_SHOWN,
  CITY_ELSEWHERE,
  centersInCity,
  cityFacts,
  generatedFaq,
  indexedOnly,
} from '@/lib/city-data';
import { listCityHealthCenters } from '@/lib/api/cruising-safety';
import { healthAnchor, type HealthCenter } from '@/lib/cruising-safety';
import { healthCityPath, isHealthCityIndexed } from '@/lib/health-city';
import { OsmFooter, OsmNotice } from '@/components/cruising/OsmNotice';
import { Breadcrumb } from '@/components/seo/Breadcrumb';
import { anyOsmSpot } from '@/lib/osm';
import { indexableListed } from '@/lib/cruising-indexing';
import { placesTrail, trailCrumbs, trailItems } from '@/lib/cruising-trail';
import { breadcrumbJsonLd, graph, itemListJsonLd } from '@/lib/structured-data';
import places from '@/components/cruising/CruisingPlaces.module.css';
import styles from '@/components/cruising/Cruising.module.css';
import card from '@/components/cruising/CruisingCard.module.css';
import {
  getCruisingCity,
  getCruisingPlaces,
  getCruisingStatus,
  listCruisingActive,
  type CruisingCity,
  type CruisingStatus,
} from '@/lib/api/cruising';
import { getCurrentUser } from '@/lib/auth/session';
import {
  activeCounts,
  activeSpots,
  countryFromParam,
  countryName,
  countryWords,
  cruisingPath,
  formatRating,
  gridBboxAround,
  placeHref,
  SLUG,
  spotHref,
} from '@/lib/cruising';
import { cityFilterHref, cityTypeFilter } from '@/lib/cruising-places';
import { alertCounts } from '@/lib/cruising-community';
import { listCruisingSafetyInBox } from '@/lib/api/cruising-community';
import { roomHref } from '@/lib/cruising-rooms';
import { getSatelliteConfig } from '@/lib/api/cruising-map';
import { boundsOf } from '@/lib/cruising-map';
import { satelliteBox } from '@/lib/cruising-satellite';
import { requestWebapp } from '@/lib/webapp-request';
import { webappMetadata, webappMissingMetadata, webappUrl } from '@/lib/webapp-seo';
import { fitDescription, fitTitle } from '@/lib/seo-text';
import { BRAND } from '@/lib/brand';
import adult from '@/components/adult/adult.module.css';
import { Icon } from '@/components/ui/Icon';

type PageProps = {
  params: Promise<{ locale: string; country: string; city: string }>;
  searchParams: Promise<{
    type?: string | string[];
    meetups?: string | string[];
    visitors?: string | string[];
  }>;
};

const loadCity = cache(async (countryParam: string, citySlug: string) => {
  const code = countryFromParam(countryParam);
  if (!code || !SLUG.test(citySlug)) return null;
  return getCruisingCity(code, citySlug);
});

export async function generateMetadata({ params, searchParams }: PageProps): Promise<Metadata> {
  const { locale: rawLocale, country: countryParam, city: citySlug } = await params;
  const locale = resolveCruisingLocale(rawLocale);
  const city = await loadCity(countryParam, citySlug);
  // A city that is not there is a 404: no address or card of its own (the page says so).
  const missing = await getTranslations({ locale, namespace: 'NotFound' });
  if (!city) return webappMissingMetadata(missing('metaTitle'));
  const t = await getTranslations({ locale, namespace: 'Cruising.places' });
  const country = countryName(city.countryCode, locale);
  // The count is the live spots the page lists. A long city name takes the shorter wording.
  const values = { city: city.city, country, count: cityFacts(city.items, 0, city).total };
  // A filtered list is the same page: its canonical stays the city's, and it isn't indexed.
  return webappMetadata({
    app: 'cruising',
    locale,
    path: `/places/${countryParam.toLowerCase()}/${city.citySlug}`,
    title: fitTitle(
      [t('cityMetaTitle', values), t('cityMetaTitleShort', values), t('cityMetaTitleMin', values)],
      BRAND.name,
    ),
    description: fitDescription([
      t('cityMetaDescription', values),
      t('cityMetaDescriptionShort', values),
    ]),
    ...cityRobots(pagedOrType(await searchParams), city),
    // A member who has entered also sees meetups and visitors here: for them the label stays.
    memberContent: (await entryStatus())?.onboarded === true,
  });
}

/**
 * What makes the page not the plain one: a type filter, or a later page of the meetups or of the
 * visitors (the same page, not indexed).
 */
function pagedOrType(search: {
  type?: string | string[];
  meetups?: string | string[];
  visitors?: string | string[];
}): string | string[] | undefined {
  return search.type ?? (search.meetups || search.visitors ? 'page' : undefined);
}

/** Cruising's state of the signed-in person, or null (signed out, or it can't be read). */
async function entryStatus(): Promise<CruisingStatus | null> {
  if (!(await getCurrentUser())) return null;
  try {
    return await getCruisingStatus();
  } catch {
    return null;
  }
}

/**
 * Who is at the city's spots now, for a member who has entered; null for anyone else, and then
 * nothing about presence is asked for. Asked for the grid box around the city.
 */
async function cityPresence(
  city: CruisingCity,
  status: CruisingStatus | null,
): Promise<Map<string, number> | null> {
  if (!status?.onboarded) return null;
  try {
    const box = gridBboxAround(city.items);
    if (!box) return new Map();
    const ids = new Set(city.items.map((spot) => spot.id));
    const items = (await listCruisingActive(box)).filter((item) => ids.has(item.spotId));
    return activeCounts([{ items }]);
  } catch {
    // The page is public: it still works when presence can't be read.
    return null;
  }
}

/**
 * The city's spots with active safety alerts, for a member who has entered; null for anyone else
 * (nothing is asked). The same grid box as presence.
 */
async function cityAlerts(
  city: CruisingCity,
  status: CruisingStatus | null,
): Promise<Map<string, number> | null> {
  if (!status?.onboarded) return null;
  try {
    const box = gridBboxAround(city.items);
    if (!box) return new Map();
    const ids = new Set(city.items.map((spot) => spot.id));
    const items = (await listCruisingSafetyInBox(box)).filter((item) => ids.has(item.spotId));
    return alertCounts([{ items }]);
  } catch {
    return null;
  }
}

const RELATED_WAIT_MS = 1500;

/**
 * The cities to link under the text, from the places list; none when it can't be read. Only cities
 * that are indexed themselves: a page never recommends a `noindex` one.
 */
async function relatedFor(
  city: CruisingCity,
  content: { nearby: readonly string[]; elsewhere?: number },
) {
  const none = { kind: 'nearby' as const, cities: [] };
  try {
    // A slow list never holds the page: past a second and a half the section is left out.
    const list = await Promise.race([
      getCruisingPlaces(),
      new Promise<null>((resolve) => setTimeout(resolve, RELATED_WAIT_MS, null)),
    ]);
    const country = list?.countries.find((entry) => entry.countryCode === city.countryCode);
    return country ? relatedCities(content, indexedOnly(country.cities), city.citySlug) : none;
  } catch {
    return none;
  }
}

/**
 * The city's testing centres from the health data, waiting at most as long as the places list;
 * null when they can't be read in time (the page then only links to the health page).
 */
async function centersFor(city: CruisingCity): Promise<HealthCenter[] | null> {
  try {
    const all = await Promise.race([
      listCityHealthCenters(city.countryCode, city.citySlug),
      new Promise<null>((resolve) => setTimeout(resolve, RELATED_WAIT_MS, null)),
    ]);
    return all ? centersInCity(all, city.countryCode, city.citySlug) : null;
  } catch {
    return null;
  }
}

/** The number beside a filter's name; read as "Park (8)", where the eye sees a gap. */
function FilterCount({ count }: { count: number }) {
  return (
    <span className={places.filterCount}>
      <span className={styles.srOnly}> (</span>
      {count}
      <span className={styles.srOnly}>)</span>
    </span>
  );
}

/** The spots of a city, best rated first; for entered members, who is there now. */
export default async function CruisingCityPage({ params, searchParams }: PageProps) {
  const { locale: rawLocale, country: countryParam, city: citySlug } = await params;
  const locale = resolveCruisingLocale(rawLocale);
  const city = await loadCity(countryParam, citySlug);
  if (!city) notFound();
  const search = await searchParams;
  const typeParam = search.type;
  const type = cityTypeFilter(typeParam);
  const spots = type ? city.items.filter((spot) => spot.type === type) : city.items;
  const unrated = spots.filter((spot) => spot.ratingCount === 0);
  const onHost = (await requestWebapp()) === 'cruising';
  // The map token (null draws no toggle), asked beside the page's other calls, not in the JSX.
  const satellite =
    spots.length > 0
      ? getSatelliteConfig(locale, onHost, satelliteBox(boundsOf(spots)))
      : Promise.resolve(null);
  const t = await getTranslations({ locale, namespace: 'Cruising.places' });
  const tt = await getTranslations({ locale, namespace: 'Cruising.types' });
  const tm = await getTranslations({ locale, namespace: 'Cruising.spot' });
  const tmap = await getTranslations({ locale, namespace: 'Cruising.map' });
  const country = countryName(city.countryCode, locale);
  const status = await entryStatus();
  // The long text is for the city's own page: a filtered view or a later page is noindex and would repeat it.
  const view = pagedOrType(search);
  const own = showsCityContent(view) ? cityContent(city.countryCode, city.citySlug) : null;
  const text = own?.text[locale] ?? null;
  // One answer for the page's robots and its structured data: a noindex page carries none.
  const indexed = isCityPageIndexed(view, city);
  // What an indexed city adds from the data: its testing centres, nearby cities and a generated FAQ.
  const [presence, safety, related, centers] = await Promise.all([
    cityPresence(city, status),
    cityAlerts(city, status),
    own || indexed ? relatedFor(city, own ?? { nearby: [], elsewhere: CITY_ELSEWHERE }) : null,
    indexed ? centersFor(city) : null,
  ]);
  const active = presence ? activeSpots(city.items, presence) : [];
  const base = placeHref(city.countryCode, city.citySlug);
  const url = (path: string) => webappUrl('cruising', locale, path);
  const tc = await getTranslations({ locale, namespace: 'CruisingHealthCenters' });
  const facts = cityFacts(city.items, centers?.length ?? 0, city);
  // The city's own health page when it is worth reading (and ranking); else its place on the list.
  const centersHref = isHealthCityIndexed(centers?.length)
    ? `/cruising${healthCityPath(city.countryCode, city.citySlug)}`
    : `/cruising/health#${healthAnchor(city.countryCode, city.citySlug)}`;
  const types = facts.types;
  const faq =
    indexed && !text
      ? generatedFaq(facts, city.city, {
          // The key is one of this namespace's: the generator names it, the page's translator reads it.
          text: (key, values) => t(key as Parameters<typeof t>[0], values),
          type: (type) => tt(type),
          list: (items) => new Intl.ListFormat(locale, { type: 'conjunction' }).format(items),
          rating: formatRating,
        })
      : [];
  const pageUrl = url(`/places/${countryParam.toLowerCase()}/${city.citySlug}`);
  const trail = placesTrail({
    places: t('title'),
    country: { code: city.countryCode, name: country },
    city: { slug: city.citySlug, name: city.city },
  });

  return (
    <>
      {indexed ? (
        <JsonLd
          data={graph(
            breadcrumbJsonLd(trailCrumbs(trail, url)),
            itemListJsonLd(
              indexableListed(spots).map((spot) => ({
                name: spot.name,
                url: url(`/spots/${spot.slug}`),
              })),
            ),
          )}
        />
      ) : null}
      {/* Only the hand-written FAQ is markup: a generated one is visible text and nothing more. */}
      {indexed && text ? <JsonLd data={faqJsonLd(text.faq, locale, pageUrl)} /> : null}
      <Breadcrumb label={t('breadcrumb')} items={trailItems(trail)} />
      <h1 className={adult.pageTitle}>{t('cityTitle', { city: city.city, country })}</h1>
      <p className={adult.muted}>{t('spots', { count: facts.total })}</p>
      {text ? <CityIntro paragraphs={text.intro} /> : null}
      {indexed ? (
        <section className={places.summary} aria-labelledby="city-summary">
          <h2 id="city-summary" className={adult.sectionTitle}>
            {t('summaryTitle', { city: city.city })}
          </h2>
          <CitySummary
            facts={facts}
            words={{
              spots: t('statSpots'),
              reviews: t('statReviews'),
              centers: t('statCenters'),
              centersHref,
              label: t('summaryTitle', { city: city.city }),
              type: (type) => tt(type),
              typeHref: (type) => cityFilterHref(base, type),
            }}
          />
        </section>
      ) : null}
      {presence ? (
        <section className={styles.activeSection} aria-labelledby="active-now-title">
          <h2 id="active-now-title" className={adult.sectionTitle}>
            {t('activeTitle')}
          </h2>
          {active.length > 0 ? (
            <ul className={styles.activeList}>
              {active.map((spot) => (
                <li key={spot.id}>
                  <Link href={spotHref(spot.slug)} className={adult.inlineLink}>
                    {spot.name}
                  </Link>{' '}
                  <span className={styles.hereBadge}>{t('hereNow', { count: spot.here })}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className={adult.muted}>{t('activeNone')}</p>
          )}
        </section>
      ) : null}
      {status?.allowed ? (
        <p>
          <Link
            href={roomHref(city.countryCode, city.citySlug)}
            className={`${adult.inlineLink} link-alone`}
          >
            {t('roomLink', { city: city.city })}
          </Link>
        </p>
      ) : null}
      {status?.allowed ? (
        <CityCommunity
          locale={locale}
          countryCode={city.countryCode}
          citySlug={city.citySlug}
          city={city.city}
          status={status}
          type={typeof typeParam === 'string' ? typeParam : undefined}
          meetupsAfter={cleanCursor(search.meetups)}
          visitorsAfter={cleanCursor(search.visitors)}
        />
      ) : null}
      {types.length > 1 ? (
        <nav aria-label={t('filterLabel')} className={places.filter}>
          <ul className={places.filterList}>
            <li>
              <Link
                href={base}
                className={places.filterLink}
                aria-current={type ? undefined : 'page'}
              >
                {t('filterAll')}
                <FilterCount count={facts.total} />
              </Link>
            </li>
            {types.map((entry) => (
              <li key={entry.type}>
                <Link
                  href={cityFilterHref(base, entry.type)}
                  className={places.filterLink}
                  aria-current={type === entry.type ? 'page' : undefined}
                >
                  {tt(entry.type)}
                  <FilterCount count={entry.count} />
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}
      {spots.length > 0 ? (
        <div className={places.cityMapBlock}>
          <CityMap
            spots={spots}
            active={presence ? Object.fromEntries(presence) : undefined}
            alerts={safety ? Object.fromEntries(safety) : undefined}
            spotBase={cruisingPath(locale, '/spots/', onHost)}
            label={t('mapLabel', { city: city.city })}
            satellite={await satellite}
          />
        </div>
      ) : null}
      <h2 className={adult.sectionTitle}>{t('spotsTitle')}</h2>
      {/* One invitation for the places nobody has rated, not a line of dead text on each card. */}
      {unrated.length > 0 && unrated[0] ? (
        <p className={places.invite}>
          {t('firstReviewInvite', { count: unrated.length })}{' '}
          <Link href={`${spotHref(unrated[0].slug)}#reviews-title`} className={adult.inlineLink}>
            {t('firstReviewLink', { name: unrated[0].name })}
          </Link>
        </p>
      ) : null}
      {spots.length === 0 ? (
        <p className={places.empty}>
          {t('filterEmpty')}{' '}
          <Link href={base} className={adult.inlineLink}>
            {t('filterClear')}
          </Link>
        </p>
      ) : (
        <ul className={card.grid}>
          {spots.map((spot) => (
            <li key={spot.id} className={`${card.card} ${places.placeCard}`}>
              <h3 className={`${card.title} ${places.placeName}`}>
                <Link href={spotHref(spot.slug)} className={places.cover}>
                  {spot.name}
                </Link>
              </h3>
              <p className={card.meta}>
                <span className={styles.typeTag}>{tt(spot.type)}</span>
                {spot.ratingCount > 0 ? (
                  <span>
                    {tm('rating', {
                      rating: formatRating(spot.ratingAvg),
                      count: spot.ratingCount,
                    })}
                  </span>
                ) : null}
                {(safety?.get(spot.id) ?? 0) > 0 ? (
                  <span className={places.alertNote}>
                    <Icon name="warning" size="sm" />{' '}
                    {tmap('safetyAlerts', { count: safety?.get(spot.id) ?? 0 })}
                  </span>
                ) : null}
                {(presence?.get(spot.id) ?? 0) > 0 ? (
                  <span className={styles.hereBadge}>
                    {t('hereNow', { count: presence?.get(spot.id) ?? 0 })}
                  </span>
                ) : null}
              </p>
            </li>
          ))}
        </ul>
      )}
      {anyOsmSpot(spots) ? <OsmNotice locale={locale} /> : <OsmFooter locale={locale} />}
      {indexed ? (
        <CityBlock id="city-centers" title={t('centersTitle', { city: city.city })}>
          <CityCenters
            lead={
              centers && centers.length > 0
                ? t('centersLead', { count: centers.length, city: city.city })
                : null
            }
            centers={(centers ?? []).slice(0, CITY_CENTERS_SHOWN).map((center) => ({
              id: center.id,
              name: center.name,
              address: center.address,
              tags: [
                center.free ? tc('free') : null,
                center.anonymous ? tc('anonymous') : null,
                center.rapid ? tc('rapid') : null,
              ].filter((value): value is string => value !== null),
            }))}
            link={t('centersLink', { city: city.city })}
            none={centers ? t('centersNone', { city: city.city }) : null}
            all={t('centersAll')}
            href={centersHref}
          />
        </CityBlock>
      ) : null}
      {text ? (
        <>
          <CityBlock id="city-grouping" title={t('contentGroupingTitle')}>
            <p>{text.grouping}</p>
            <CityChips>
              {types.map((entry) => (
                <li key={entry.type}>
                  <Link href={cityFilterHref(base, entry.type)} className={cityContentStyles.chip}>
                    {tt(entry.type)}
                    <FilterCount count={entry.count} />
                  </Link>
                </li>
              ))}
            </CityChips>
          </CityBlock>
          <CityBlock id="city-safety" title={t('contentSafetyTitle')}>
            <CityNotes notes={text.safety} />
          </CityBlock>
        </>
      ) : null}
      {text || (indexed && faq.length > 0) ? (
        <CityBlock id="city-faq" title={t('contentFaqTitle')}>
          <CityFaq faq={text?.faq ?? faq} />
        </CityBlock>
      ) : null}
      {related && related.cities.length > 0 ? (
        <CityBlock
          id="city-nearby"
          title={
            related.kind === 'nearby'
              ? t('contentNearbyTitle')
              : t('contentOthersTitle', countryWords(city.countryCode, locale))
          }
        >
          <CityChips>
            {related.cities.map((entry) => (
              <li key={entry.citySlug}>
                <Link
                  href={placeHref(city.countryCode, entry.citySlug)}
                  className={cityContentStyles.chip}
                >
                  {entry.city}
                </Link>
              </li>
            ))}
          </CityChips>
        </CityBlock>
      ) : null}
    </>
  );
}
