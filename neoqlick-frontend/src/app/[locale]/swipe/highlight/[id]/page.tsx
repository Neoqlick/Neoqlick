import type { Metadata, Viewport } from 'next';
import { getTranslations } from 'next-intl/server';
import { FlashViewer } from '@/components/swipe/FlashViewer';
import { resolveCruisingLocale } from '@/i18n/locale';
import { redirectToCompletion } from '@/lib/account-complete';
import { isAccountIncomplete, isApiError } from '@/lib/api/errors';
import { getSwipeStatus } from '@/lib/api/swipe';
import { getHighlight, type HighlightView } from '@/lib/api/swipe-highlights';
import { requireUser } from '@/lib/auth/session';
import type { SeqPerson } from '@/lib/flash-viewer-machine';
import { parseFlashPlace } from '@/lib/swipe-places';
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
  const t = await getTranslations({ locale, namespace: 'Swipe.highlights' });
  return { title: t('viewerTitle'), robots: { index: false, follow: false } };
}

/**
 * A Destacado in the full-screen viewer: the Flashes this viewer may see, in the
 * author's order, with the viewer's bars, gestures and keys. Nothing is recorded and nobody is
 * listed (so there is no card and no warning, one line says nobody is told), and there is no
 * reaction or reply; the viewer can report and block. At the end it goes back to the profile. A
 * plain page load, no ad, never indexed. A Destacado with nothing for this viewer is "not available".
 */
export default async function SwipeHighlightPage({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  const { locale: raw, id } = await params;
  const locale = resolveCruisingLocale(raw);
  await requireUser(locale, `/${locale}/swipe/highlight/${id}`);
  const status = await getSwipeStatus();
  const gate = await SwipeGate({ locale, status });
  if (gate) return gate;

  const onSwipeHost = (await requestWebapp()) === 'swipe';
  const base = onSwipeHost ? `/${locale}` : `/${locale}/swipe`;

  let view: HighlightView | null = null;
  if (UUID.test(id)) {
    try {
      view = await getHighlight(id);
    } catch (error) {
      if (isAccountIncomplete(error)) redirectToCompletion(locale, 'swipe');
      // The one "not available": a Destacado that is gone, hidden or empty for this viewer.
      if (!isApiError(error) || error.status !== 404) throw error;
    }
  }

  const mine = Boolean(view?.nickname) && view?.nickname === status.profile?.nickname;
  const people: SeqPerson[] = view
    ? [
        {
          key: view.id,
          nickname: view.nickname,
          verified: false,
          fromMatch: false,
          photoId: null,
          matchId: null,
          mine: false,
          source: { kind: 'highlight', highlightId: view.id, own: mine },
          flashes: view.items.map((item) => ({
            id: item.id,
            once: false,
            seen: true,
            ageHours: null,
            ageDays: item.ageDays,
            ref: item.ref,
            place: parseFlashPlace(item.place),
          })),
        },
      ]
    : [];

  // At the end it goes back to the profile it came from: the person's page, or one's own.
  const backHref =
    view?.nickname && !mine ? `${base}/people/${encodeURIComponent(view.nickname)}` : `${base}/me`;

  return (
    <FlashViewer
      locale={locale}
      people={people}
      start={{ person: 0, flash: 0 }}
      blur={status.profile?.blurPhotos ?? false}
      base={base}
      backHref={backHref}
      fileBaseHref={`${base}/flash-file`}
      ownFileBaseHref={`${base}/flash-file/own`}
      followAddress={false}
    />
  );
}
