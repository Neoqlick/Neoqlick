import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { LiveDirectory } from '@/components/swipe/LiveDirectory';
import { resolveLocale } from '@/i18n/locale';
import { isApiError } from '@/lib/api/errors';
import { getSwipeStatus } from '@/lib/api/swipe';
import { listLiveStreams } from '@/lib/api/swipe-social';
import { socialFlags } from '@/lib/app-menus';
import { requireUser } from '@/lib/auth/session';
import { SwipeGate } from '../Gate';
import { refreshLivesAction } from './actions';

export const metadata: Metadata = { robots: { index: false, follow: false } };

type PageProps = { params: Promise<{ locale: string }> };

/** Swipe Live directory: active Instagram-style broadcasts and Go Live entry. */
export default async function SwipeLivePage({ params }: PageProps) {
  const locale = resolveLocale((await params).locale);
  await requireUser(locale, `/${locale}/swipe/live`);
  const status = await getSwipeStatus();
  const gate = await SwipeGate({ locale, status });
  if (gate) return gate;
  if (!socialFlags(status.social).live) notFound();

  let items;
  try {
    items = await listLiveStreams();
  } catch (error) {
    if (isApiError(error) && error.status === 404) notFound();
    throw error;
  }

  return (
    <LiveDirectory
      locale={locale}
      initial={items}
      blur={status.profile?.blurPhotos ?? false}
      refreshAction={refreshLivesAction}
    />
  );
}
