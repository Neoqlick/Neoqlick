import type { Metadata, Viewport } from 'next';
import { getTranslations } from 'next-intl/server';
import { FlashViewer } from '@/components/swipe/FlashViewer';
import { resolveCruisingLocale } from '@/i18n/locale';
import { redirectToCompletion } from '@/lib/account-complete';
import { isAccountIncomplete } from '@/lib/api/errors';
import { getSwipeStatus } from '@/lib/api/swipe';
import { getArchivePage } from '@/lib/api/swipe-highlights';
import { getFlashTray } from '@/lib/api/swipe-social';
import { requireUser } from '@/lib/auth/session';
import type { SeqPerson } from '@/lib/flash-viewer-machine';
import { parsePage } from '@/lib/format';
import { archiveAgeDays } from '@/lib/swipe-highlights';
import { parseFlashPlace, type FlashPlace } from '@/lib/swipe-places';
import { requestWebapp } from '@/lib/webapp-request';
import { SwipeGate } from '../../Gate';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The viewer draws under the notch and the home bar, as the Flash viewer does. */
export const viewport: Viewport = { viewportFit: 'cover' };

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Swipe.flash.viewer' });
  return { title: t('title'), robots: { index: false, follow: false } };
}

/**
 * One archived Flash in the author's viewer: the Flashes of the archive page the person
 * came from, newest first, starting at this one. Private to the author (the API answers 404 for
 * anyone else's), a plain page load and no ad. The Highlight button and Delete are the author's.
 */
export default async function SwipeArchiveViewerPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { locale: raw, id } = await params;
  const locale = resolveCruisingLocale(raw);
  await requireUser(locale, `/${locale}/swipe/archive/${id}`);
  const status = await getSwipeStatus();
  const gate = await SwipeGate({ locale, status });
  if (gate) return gate;

  const base = (await requestWebapp()) === 'swipe' ? `/${locale}` : `/${locale}/swipe`;
  const page = parsePage((await searchParams).page);
  const now = Date.now();

  let flashes: {
    id: string;
    ageDays: number | null;
    once: boolean;
    place: FlashPlace | null;
  }[] = [];
  let start = 0;
  if (UUID.test(id)) {
    const archive = await getArchivePage(page).catch((error: unknown) => {
      if (isAccountIncomplete(error)) redirectToCompletion(locale, 'swipe');
      return null;
    });
    const items = archive?.items ?? [];
    flashes = items.map((item) => ({
      id: item.id,
      ageDays: archiveAgeDays(item.endedAt, now),
      once: item.viewMode === 'ONCE',
      place: parseFlashPlace(item.place),
    }));
    start = flashes.findIndex((flash) => flash.id === id);
    if (start < 0) {
      // Not on that page (an old link): the Flash alone; the API says 404 when it is not theirs.
      flashes = [{ id, ageDays: null, once: false, place: null }];
      start = 0;
    }
  }
  const tray = await getFlashTray().catch(() => null);

  const people: SeqPerson[] =
    flashes.length === 0
      ? []
      : [
          {
            key: 'archive',
            nickname: status.profile?.nickname ?? null,
            verified: false,
            fromMatch: false,
            photoId: tray?.mine.photoId ?? null,
            matchId: null,
            mine: true,
            source: { kind: 'archive' },
            flashes: flashes.map((flash) => ({
              id: flash.id,
              once: flash.once,
              seen: true,
              ageHours: null,
              ageDays: flash.ageDays,
              place: flash.place,
            })),
          },
        ];

  return (
    <FlashViewer
      locale={locale}
      people={people}
      start={{ person: 0, flash: start }}
      blur={status.profile?.blurPhotos ?? false}
      base={base}
      backHref={`${base}/archive${page > 1 ? `?page=${page}` : ''}`}
      fileBaseHref={`${base}/flash-file`}
      ownFileBaseHref={`${base}/flash-file/own`}
    />
  );
}
