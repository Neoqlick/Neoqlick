import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { MeShell } from '@/components/app/MeShell';
import { PlaceMap, type PlaceMapLabels } from '@/components/swipe/PlaceMap';
import { PlacePeople } from '@/components/swipe/PlacePeople';
import { resolveCruisingLocale } from '@/i18n/locale';
import { redirectToCompletion } from '@/lib/account-complete';
import { isAccountIncomplete, isApiError } from '@/lib/api/errors';
import { getSwipeStatus } from '@/lib/api/swipe';
import { getPlacePage } from '@/lib/api/swipe-places';
import { requireUser } from '@/lib/auth/session';
import { firstParam } from '@/lib/format';
import { knownKind, placeBackHref, placeGrid, PLACE_KEY } from '@/lib/swipe-places';
import { requestWebapp } from '@/lib/webapp-request';
import { SwipeGate } from '../../Gate';

/** Read on every request, for the person who asks: nothing of it is kept or shared. */
export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Swipe.place' });
  // A fixed title: the place opened is not for a tab strip or a history. Behind the account and
  // never indexed; the layout's `rating: adult` stays (this page defines no `other`), and the
  // referrer is `strict-origin` like the Flash pages it is reached from.
  return {
    title: t('title'),
    robots: { index: false, follow: false },
    referrer: 'strict-origin',
  };
}

type PageProps = {
  params: Promise<{ locale: string; key: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * A place's page, reached from a Flash the person opened (a Destacado's item or their own archive
 * too): its name and kind, a fixed nine-tile map and the people who have a Flash there, as the
 * API sends them, and nothing else. The API answers 404 for every cause (an unknown place, a
 * Flash the person may not see, a wrong context, garbage), and so does this page, the same one.
 * No ad, no count of what is hidden, and nothing of it in an address but the key and the Flash.
 */
export default async function SwipePlacePage({ params, searchParams }: PageProps) {
  const { locale: raw, key } = await params;
  const locale = resolveCruisingLocale(raw);
  const query = await searchParams;
  const flash = firstParam(query.flash);
  const highlight = firstParam(query.highlight);
  const archive = firstParam(query.archive);
  // Signing in comes back to this very page: the Flash (and its context) is what the API reads.
  const comeBack = new URLSearchParams({
    ...(flash ? { flash } : {}),
    ...(highlight ? { highlight } : {}),
    ...(archive ? { archive } : {}),
  }).toString();
  await requireUser(
    locale,
    `/${locale}/swipe/place/${encodeURIComponent(key)}${comeBack ? `?${comeBack}` : ''}`,
  );
  const status = await getSwipeStatus();
  const gate = await SwipeGate({ locale, status });
  if (gate) return gate;

  // Nothing is asked for a key or a Flash that cannot be one: the same not-found as any other cause.
  if (!PLACE_KEY.test(key) || !flash) notFound();

  let page: Awaited<ReturnType<typeof getPlacePage>>;
  try {
    page = await getPlacePage(key, {
      flash,
      ...(highlight ? { highlight } : {}),
      ...(archive ? { archive } : {}),
    });
  } catch (error) {
    if (isAccountIncomplete(error)) redirectToCompletion(locale, 'swipe');
    if (isApiError(error) && error.status === 404) notFound();
    throw error;
  }

  const t = await getTranslations({ locale, namespace: 'Swipe.place' });
  const tk = await getTranslations({ locale, namespace: 'FlashComposer.place' });
  const tm = await getTranslations({ locale, namespace: 'Cruising.map' });
  const base = (await requestWebapp()) === 'swipe' ? `/${locale}` : `/${locale}/swipe`;
  const kind = knownKind(page.place.kind);
  const labels: PlaceMapLabels = {
    map: t('mapLabel', { name: page.place.name }),
    noMap: t('noMap'),
    tileError: t('tileError'),
    layerGroup: tm('layerGroup'),
    layerMap: tm('layerMap'),
    layerSatellite: tm('layerSatellite'),
    satellitePaused: tm('satellitePaused'),
  };
  const back = placeBackHref(base, {
    flash,
    highlight: highlight ?? null,
    archive: Boolean(archive),
  });

  return (
    <MeShell title={page.place.name} lead={kind ? tk(`kinds.${kind}`) : undefined}>
      <PlaceMap
        grid={placeGrid(page.place.lat, page.place.lon)}
        base={base}
        mapToken={page.mapToken}
        satellite={page.satellite}
        labels={labels}
        attribution={tk.rich('attribution', {
          link: (chunks) => (
            <a
              href="https://www.openstreetmap.org/copyright"
              target="_blank"
              rel="noopener noreferrer"
            >
              {chunks}
            </a>
          ),
        })}
      />
      <PlacePeople
        locale={locale}
        people={page.people}
        blur={status.profile?.blurPhotos ?? false}
        base={base}
      />
      <p>
        <a href={back}>{t('back')}</a>
      </p>
    </MeShell>
  );
}
