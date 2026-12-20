import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { cache } from 'react';
import { FavoriteStar } from '@/components/cruising/FavoriteStar';
import { ReportDetails } from '@/components/cruising/ReportDetails';
import { SpotHours } from '@/components/cruising/SpotHours';
import { SpotMeetups } from '@/components/cruising/SpotMeetups';
import { SpotPresence } from '@/components/cruising/SpotPresence';
import { SpotSafetyAlerts } from '@/components/cruising/SpotSafetyAlerts';
import { SpotLocationMap } from '@/components/cruising/SpotLocationMap';
import { SpotReviews } from '@/components/cruising/SpotReviews';
import { OsmNotice, OsmWebsite } from '@/components/cruising/OsmNotice';
import cruising from '@/components/cruising/Cruising.module.css';
import { Breadcrumb } from '@/components/seo/Breadcrumb';
import { JsonLd } from '@/components/seo/JsonLd';
import { placesTrail, trailCrumbs, trailItems } from '@/lib/cruising-trail';
import { breadcrumbJsonLd, graph, spotJsonLd } from '@/lib/structured-data';
import { Link } from '@/i18n/navigation';
import { resolveCruisingLocale } from '@/i18n/locale';
import { isSpotIndexable, thinPageRobots } from '@/lib/cruising-indexing';
import { getCruisingSpot, getCruisingStatus, type CruisingStatus } from '@/lib/api/cruising';
import { getCurrentUser } from '@/lib/auth/session';
import { cleanTags, countryName, formatRating, mapHref, SLUG } from '@/lib/cruising';
import { parsePage } from '@/lib/format';
import { splitSpotTips } from '@/lib/spot-tips';
import { webappMetadata, webappMissingMetadata, webappUrl } from '@/lib/webapp-seo';
import { clip, DESCRIPTION_MAX, fitDescription, fitTitle } from '@/lib/seo-text';
import { BRAND } from '@/lib/brand';
import adult from '@/components/adult/adult.module.css';

type PageProps = {
  params: Promise<{ locale: string; slug: string }>;
  searchParams: Promise<{ page?: string | string[] }>;
};

const loadSpot = cache(async (slug: string) => (SLUG.test(slug) ? getCruisingSpot(slug) : null));

export async function generateMetadata({ params }: Pick<PageProps, 'params'>): Promise<Metadata> {
  const { locale: rawLocale, slug } = await params;
  const locale = resolveCruisingLocale(rawLocale);
  const spot = await loadSpot(slug);
  // A spot that is gone is a 404: no address or card of its own (the page says so).
  const missing = await getTranslations({ locale, namespace: 'NotFound' });
  if (!spot) return webappMissingMetadata(missing('metaTitle'));
  const t = await getTranslations({ locale, namespace: 'Cruising.spot' });
  // A description of blanks is no description.
  const written = spot.description?.trim();
  const values = {
    name: spot.name,
    city: spot.city,
    country: countryName(spot.countryCode, locale),
  };
  return webappMetadata({
    app: 'cruising',
    locale,
    path: `/spots/${spot.slug}`,
    title: fitTitle([t('metaTitle', values), t('metaTitleShort', values)], BRAND.name),
    // The team's text when there is one; otherwise what the data says, so no description is empty.
    description: fitDescription(
      written ? [clip(written, DESCRIPTION_MAX)] : [t('metaDescriptionFallback', values)],
    ),
    // A spot with no real description and no review is open to members but not worth ranking.
    ...thinPageRobots(
      isSpotIndexable({
        descriptionLength: [...(written ?? '')].length,
        reviewCount: spot.ratingCount,
      }),
    ),
  });
}

/** One spot: public information with a small map; reviews and reports for members who entered. */
export default async function CruisingSpotPage({ params, searchParams }: PageProps) {
  const { locale: rawLocale, slug } = await params;
  const locale = resolveCruisingLocale(rawLocale);
  const spot = await loadSpot(slug);
  if (!spot) notFound();

  const t = await getTranslations({ locale, namespace: 'Cruising.spot' });
  const tt = await getTranslations({ locale, namespace: 'Cruising.types' });
  const tg = await getTranslations({ locale, namespace: 'Cruising.tags' });
  const tags = cleanTags(spot.tags ?? []);
  const { tips, source } = splitSpotTips(spot.tips);
  const user = await getCurrentUser();
  let status: CruisingStatus | null = null;
  if (user) {
    try {
      status = await getCruisingStatus();
    } catch {
      // The page is public: it still works when Cruising's state can't be read.
    }
  }
  const page = parsePage((await searchParams).page);
  const country = countryName(spot.countryCode, locale);
  // The page's robots and its structured data answer to the same rule: noindex carries none.
  const written = spot.description?.trim();
  const indexed = isSpotIndexable({
    descriptionLength: [...(written ?? '')].length,
    reviewCount: spot.ratingCount,
  });
  const url = (path: string) => webappUrl('cruising', locale, path);
  const trail = placesTrail({
    places: t('places'),
    country: { code: spot.countryCode, name: country },
    city: { slug: spot.citySlug, name: spot.city },
    spot: { slug: spot.slug, name: spot.name },
  });

  return (
    <article>
      {indexed ? (
        <JsonLd
          data={graph(
            spotJsonLd({
              url: url(`/spots/${spot.slug}`),
              name: spot.name,
              description: written ? clip(written, 300) : '',
              type: spot.type,
              lat: spot.lat,
              lng: spot.lng,
              countryCode: spot.countryCode,
              countryName: country,
              city: spot.city,
              amenities: tags.map((tag) => tg(tag)),
            }),
            breadcrumbJsonLd(trailCrumbs(trail, url)),
          )}
        />
      ) : null}
      <Breadcrumb label={t('breadcrumb')} items={trailItems(trail)} />
      <h1 className={adult.pageTitle}>{spot.name}</h1>
      <p className={cruising.spotMeta}>
        <span className={cruising.typeTag}>{tt(spot.type)}</span>
        <span>
          {spot.city}, {country}
        </span>
        <span>
          {spot.ratingCount > 0
            ? t('rating', { rating: formatRating(spot.ratingAvg), count: spot.ratingCount })
            : t('noRatings')}
        </span>
      </p>
      {status?.onboarded ? <FavoriteStar locale={locale} spotId={spot.id} /> : null}

      <div className={cruising.spotLayout}>
        <div>
          {written ? (
            <>
              <h2 className={adult.sectionTitle}>{t('about')}</h2>
              <p className={cruising.prewrap}>{spot.description}</p>
            </>
          ) : null}
          <OsmWebsite locale={locale} osm={spot.osm ?? null} />
          {tags.length > 0 ? (
            <>
              <h2 className={adult.sectionTitle}>{t('tags')}</h2>
              <ul className={cruising.tags}>
                {tags.map((tag) => (
                  <li key={tag} className={cruising.tag}>
                    {tg(tag)}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {spot.bestTimes ? (
            <>
              <h2 className={adult.sectionTitle}>{t('bestTimes')}</h2>
              <p>{spot.bestTimes}</p>
            </>
          ) : null}
          {spot.openingHours ? (
            <>
              <h2 className={adult.sectionTitle}>{t('openingHours')}</h2>
              <p>{spot.openingHours}</p>
            </>
          ) : null}
          {tips ? (
            <>
              <h2 className={adult.sectionTitle}>{t('tips')}</h2>
              <p className={cruising.prewrap}>{tips}</p>
            </>
          ) : null}
          {source ? <p className={cruising.sourceLine}>{source}</p> : null}
          {spot.osm ? <OsmNotice locale={locale} osm={spot.osm} /> : null}
          <div className={adult.warning} role="note">
            <strong>{t('safetyTitle')}.</strong> {t('safety')}{' '}
            <Link href="/cruising/rules" className={adult.inlineLink}>
              {t('rulesLink')}
            </Link>
          </div>
        </div>
        <div>
          <SpotLocationMap
            lat={spot.lat}
            lng={spot.lng}
            name={spot.name}
            type={spot.type}
            label={t('mapLabel', { name: spot.name })}
          />
          <p className={adult.muted}>
            <Link href={mapHref(spot.lat, spot.lng)} className={`${adult.inlineLink} link-alone`}>
              {t('openMap')}
            </Link>
          </p>
        </div>
      </div>

      {status?.allowed ? (
        <>
          <SpotSafetyAlerts locale={locale} spot={spot} status={status} />
          <SpotPresence locale={locale} spot={spot} status={status} />
          <SpotMeetups locale={locale} spot={spot} status={status} />
        </>
      ) : null}
      {status?.onboarded ? <SpotHours locale={locale} spotId={spot.id} /> : null}

      <SpotReviews
        locale={locale}
        spot={spot}
        signedIn={user !== null}
        status={status}
        page={page}
      />

      {status?.allowed ? (
        <section className={cruising.section} aria-label={t('reportTitle')}>
          <h2 className={adult.sectionTitle}>{t('reportTitle')}</h2>
          <ReportDetails locale={locale} kind="correction" id={spot.id} />
          <ReportDetails locale={locale} kind="spot" id={spot.id} />
        </section>
      ) : null}
    </article>
  );
}
