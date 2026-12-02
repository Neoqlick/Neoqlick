import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { NowView } from '@/components/swipe/NowView';
import { resolveLocale } from '@/i18n/locale';
import { isApiError } from '@/lib/api/errors';
import { getSwipeStatus, listMySwipePhotos } from '@/lib/api/swipe';
import { getNowList, listNowCities } from '@/lib/api/swipe-social';
import { socialFlags } from '@/lib/app-menus';
import { requireUser } from '@/lib/auth/session';
import { hasLivePhoto } from '@/lib/swipe-photos';
import { SwipeGate } from '../Gate';
import {
  nowInterestAction,
  refreshNowAction,
  reportNowAction,
  startNowAction,
  stopNowAction,
} from './actions';

/** Behind the account: kept out of search results. */
export const metadata: Metadata = { robots: { index: false, follow: false } };

type PageProps = { params: Promise<{ locale: string }> };

/** Swipe Now: city-level availability for 60 or 120 minutes, with zero geolocation. */
export default async function SwipeNowPage({ params }: PageProps) {
  const locale = resolveLocale((await params).locale);
  await requireUser(locale, `/${locale}/swipe/now`);
  const status = await getSwipeStatus();
  const gate = await SwipeGate({ locale, status });
  if (gate) return gate;
  if (!socialFlags(status.social).now) notFound();

  let cities;
  let initial;
  let photos;
  try {
    [cities, initial, photos] = await Promise.all([
      listNowCities(),
      getNowList().catch((error) => {
        if (isApiError(error) && error.status === 403) {
          return { mine: null, waiting: false, items: [] };
        }
        throw error;
      }),
      listMySwipePhotos().catch(() => null),
    ]);
  } catch (error) {
    if (isApiError(error) && error.status === 404) notFound();
    throw error;
  }

  return (
    <NowView
      locale={locale}
      cities={cities}
      initial={initial}
      hasLivePhoto={photos === null || hasLivePhoto(photos)}
      blur={status.profile?.blurPhotos ?? false}
      startAction={startNowAction}
      stopAction={stopNowAction}
      refreshAction={refreshNowAction}
      interestAction={nowInterestAction}
      reportAction={reportNowAction}
    />
  );
}
