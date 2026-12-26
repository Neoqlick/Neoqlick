import type { Metadata, Viewport } from 'next';
import { notFound, redirect } from 'next/navigation';
import { LiveEndedPage } from '@/components/swipe/LiveEndedPage';
import { LiveViewer } from '@/components/swipe/LiveViewer';
import { resolveCruisingLocale } from '@/i18n/locale';
import { isApiError } from '@/lib/api/errors';
import { getSwipeStatus } from '@/lib/api/swipe';
import { getLiveStream, getLiveSummary } from '@/lib/api/swipe-social';
import { listLiveRecordings } from '@/lib/api/swipe-recordings';
import { parseLiveSummary } from '@/lib/live-summary';
import { requireUser } from '@/lib/auth/session';
import { SwipeGate } from '../../Gate';
import { liveTicketAction, reportLiveAction } from '../actions';

export const metadata: Metadata = { robots: { index: false, follow: false } };

/** The room is a full-screen layer under the notch and the home bar: here only, as the Flash viewer. */
export const viewport: Viewport = { viewportFit: 'cover' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type PageProps = { params: Promise<{ locale: string; id: string }> };

/** Live viewer room: live WebRTC video, comments, reactions, report. */
export default async function SwipeLiveRoomPage({ params }: PageProps) {
  const { locale: raw, id } = await params;
  const locale = resolveCruisingLocale(raw);
  await requireUser(locale, `/${locale}/swipe/live/${id}`);
  if (!UUID.test(id)) notFound();
  const status = await getSwipeStatus();
  const gate = await SwipeGate({ locale, status });
  if (gate) return gate;

  let stream;
  try {
    stream = await getLiveStream(id);
  } catch (error) {
    if (isApiError(error) && error.status === 404) {
      // A Live that has ended: its host reads the summary again; for anybody else it is as it was.
      const summary = await getLiveSummary(id)
        .then(parseLiveSummary)
        .catch(() => null);
      if (!summary) notFound();
      // Its recording, if it has one: the line that says nothing was saved is then not true.
      const recorded = await listLiveRecordings()
        .then((page) => page.items.some((item) => item.liveId === id))
        .catch(() => false);
      return <LiveEndedPage locale={locale} summary={summary} recorded={recorded} />;
    }
    throw error;
  }

  if (stream.mine) redirect(`/${locale}/swipe/live/go`);

  return (
    <LiveViewer
      locale={locale}
      stream={stream}
      blur={status.profile?.blurPhotos ?? false}
      ticketAction={liveTicketAction}
      reportAction={reportLiveAction}
    />
  );
}
