import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { LiveViewer } from '@/components/swipe/LiveViewer';
import { resolveLocale } from '@/i18n/locale';
import { isApiError } from '@/lib/api/errors';
import { getSwipeStatus } from '@/lib/api/swipe';
import { getLiveStream } from '@/lib/api/swipe-social';
import { socialFlags } from '@/lib/app-menus';
import { requireUser } from '@/lib/auth/session';
import { SwipeGate } from '../../Gate';
import { liveTicketAction, reportLiveAction } from '../actions';

export const metadata: Metadata = { robots: { index: false, follow: false } };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type PageProps = { params: Promise<{ locale: string; id: string }> };

/** Instagram-style Live viewer room: live WebRTC video, comments, reactions, report. */
export default async function SwipeLiveRoomPage({ params }: PageProps) {
  const { locale: raw, id } = await params;
  const locale = resolveLocale(raw);
  await requireUser(locale, `/${locale}/swipe/live/${id}`);
  if (!UUID.test(id)) notFound();
  const status = await getSwipeStatus();
  const gate = await SwipeGate({ locale, status });
  if (gate) return gate;
  if (!socialFlags(status.social).live) notFound();

  let stream;
  try {
    stream = await getLiveStream(id);
  } catch (error) {
    if (isApiError(error) && error.status === 404) notFound();
    throw error;
  }

  if (stream.mine) redirect(`/${locale}/swipe/live/go`);

  return (
    <LiveViewer
      locale={locale}
      stream={stream}
      ticketAction={liveTicketAction}
      reportAction={reportLiveAction}
    />
  );
}
