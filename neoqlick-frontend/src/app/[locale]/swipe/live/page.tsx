import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { LiveDirectory } from '@/components/swipe/LiveDirectory';
import { resolveCruisingLocale } from '@/i18n/locale';
import { isApiError } from '@/lib/api/errors';
import { getSwipeStatus } from '@/lib/api/swipe';
import {
  getLiveListing,
  listLiveScheduleCards,
  type LiveScheduleCard,
  type SchedulePage,
} from '@/lib/api/swipe-social';
import { requireUser } from '@/lib/auth/session';
import { SwipeGate } from '../Gate';
import { refreshLivesAction, reminderAction, scheduleCardsAction } from './actions';

export const metadata: Metadata = { robots: { index: false, follow: false } };

type PageProps = { params: Promise<{ locale: string }> };

/** A page can come short, or empty, and still have a next one: a few are read, not for ever. */
async function firstCards(): Promise<SchedulePage<LiveScheduleCard> | null> {
  try {
    const items: LiveScheduleCard[] = [];
    let next: string | null = null;
    for (let tries = 0; tries < 5; tries += 1) {
      const page: SchedulePage<LiveScheduleCard> = await listLiveScheduleCards(next);
      items.push(...page.items);
      next = page.next;
      if (items.length > 0 || !next) break;
    }
    return { items, next };
  } catch {
    // "Coming up" is a nicety: the Lives on air never wait for it or fail with it.
    return null;
  }
}

/** Swipe Live directory: active broadcasts and Go Live entry. */
export default async function SwipeLivePage({ params }: PageProps) {
  const locale = resolveCruisingLocale((await params).locale);
  await requireUser(locale, `/${locale}/swipe/live`);
  const status = await getSwipeStatus();
  const gate = await SwipeGate({ locale, status });
  if (gate) return gate;

  let listing;
  try {
    listing = await getLiveListing();
  } catch (error) {
    if (isApiError(error) && error.status === 404) notFound();
    throw error;
  }
  // No `can.schedule`: an API from before it, and its routes are not asked.
  const cards = listing.can.schedule ? await firstCards() : null;

  return (
    <LiveDirectory
      locale={locale}
      initial={listing.items}
      blur={status.profile?.blurPhotos ?? false}
      refreshAction={refreshLivesAction}
      {...(cards
        ? { schedule: { locale, initial: cards, moreAction: scheduleCardsAction, reminderAction } }
        : {})}
    />
  );
}
