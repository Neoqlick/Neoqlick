import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { LiveStudio } from '@/components/swipe/LiveStudio';
import { resolveLocale } from '@/i18n/locale';
import { getSwipeStatus } from '@/lib/api/swipe';
import { socialFlags } from '@/lib/app-menus';
import { requireUser } from '@/lib/auth/session';
import { SwipeGate } from '../../Gate';
import { endLiveAction, startLiveAction } from '../actions';

export const metadata: Metadata = { robots: { index: false, follow: false } };

type PageProps = { params: Promise<{ locale: string }> };

/** Go Live broadcast studio (camera preview, consent ticks, live WebRTC broadcast). */
export default async function SwipeGoLivePage({ params }: PageProps) {
  const locale = resolveLocale((await params).locale);
  await requireUser(locale, `/${locale}/swipe/live/go`);
  const status = await getSwipeStatus();
  const gate = await SwipeGate({ locale, status });
  if (gate) return gate;
  if (!socialFlags(status.social).live) notFound();

  return (
    <LiveStudio
      locale={locale}
      nickname={status.profile?.nickname ?? ''}
      startAction={startLiveAction}
      endAction={endLiveAction}
    />
  );
}
