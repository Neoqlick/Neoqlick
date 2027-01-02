import type { Metadata, Viewport } from 'next';
import { LiveStudio } from '@/components/swipe/LiveStudio';
import { resolveCruisingLocale } from '@/i18n/locale';
import { getSwipeStatus } from '@/lib/api/swipe';
import { getLiveListing } from '@/lib/api/swipe-social';
import { requireUser } from '@/lib/auth/session';
import { SwipeGate } from '../../Gate';
import {
  endLiveAction,
  goLiveAction,
  liveCardAction,
  liveSummaryAction,
  liveTicketAction,
  startLiveAction,
  createScheduleAction,
  deleteScheduleAction,
  mySchedulesAction,
  updateScheduleAction,
} from '../actions';

const scheduleApi = {
  mine: mySchedulesAction,
  create: createScheduleAction,
  update: updateScheduleAction,
  remove: deleteScheduleAction,
};

export const metadata: Metadata = { robots: { index: false, follow: false } };

/** The room is a full-screen layer under the notch and the home bar: here only, as the Flash viewer. */
export const viewport: Viewport = { viewportFit: 'cover' };

type PageProps = { params: Promise<{ locale: string }> };

/** Go Live broadcast studio (camera preview, consent ticks, live WebRTC broadcast). */
export default async function SwipeGoLivePage({ params }: PageProps) {
  const locale = resolveCruisingLocale((await params).locale);
  await requireUser(locale, `/${locale}/swipe/live/go`);
  const status = await getSwipeStatus();
  const gate = await SwipeGate({ locale, status });
  if (gate) return gate;

  const listing: Awaited<ReturnType<typeof getLiveListing>> = await getLiveListing().catch(() => ({
    items: [],
    can: {},
  }));
  const existingStream = listing.items.find((item) => item.mine) ?? null;

  return (
    <LiveStudio
      locale={locale}
      nickname={status.profile?.nickname ?? ''}
      blur={status.profile?.blurPhotos ?? false}
      existingStream={existingStream}
      canPractice={listing.can.practice === true}
      canRecord={listing.can.record === true}
      {...(listing.can.schedule === true ? { scheduleApi } : {})}
      startAction={startLiveAction}
      endAction={endLiveAction}
      ticketAction={liveTicketAction}
      goAction={goLiveAction}
      cardAction={liveCardAction}
      summaryAction={liveSummaryAction}
    />
  );
}
