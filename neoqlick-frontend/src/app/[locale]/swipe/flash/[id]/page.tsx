import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { FlashViewer, type FlashViewerStart } from '@/components/swipe/FlashViewer';
import { resolveCruisingLocale } from '@/i18n/locale';
import { redirectToCompletion } from '@/lib/account-complete';
import { isAccountIncomplete, isApiError } from '@/lib/api/errors';
import { getSwipeStatus, listSwipeMatches } from '@/lib/api/swipe';
import {
  getClosedFlash,
  getFlashTray,
  listMyFlashes,
  type ClosedFlash,
  type FlashTrayData,
} from '@/lib/api/swipe-social';
import { requireUser } from '@/lib/auth/session';
import type { SeqPerson } from '@/lib/flash-viewer-machine';
import { isLive, ownAgeHours } from '@/lib/swipe-flash';
import { parseFlashPlace, type FlashPlace } from '@/lib/swipe-places';
import { requestWebapp } from '@/lib/webapp-request';
import { SwipeGate } from '../../Gate';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Swipe.flash.viewer' });
  return { title: t('title'), robots: { index: false, follow: false } };
}

/** The tray's people as the viewer's sequence (no author id, no time: the tray carries none). */
function trayPeople(tray: FlashTrayData): SeqPerson[] {
  return tray.people.map((person) => ({
    key: person.flashes[0]?.id ?? person.nickname ?? '',
    nickname: person.nickname,
    verified: person.verified,
    fromMatch: person.fromMatch,
    photoId: person.photoId,
    matchId: null,
    mine: false,
    flashes: person.flashes.map((flash) => ({
      id: flash.id,
      once: flash.once,
      seen: flash.seen,
      ageHours: flash.ageHours,
    })),
  }));
}

/**
 * Dedicated Flash viewer page. `id` is where viewing starts: a person's Flash
 * found in the tray (their sequence and the people after them come from the tray), one's own
 * (their own live Flashes) or, outside the tray, the closed view's one-Flash sequence.
 * Never renders an ad zone, never prefetched, loaded fresh via plain `<a>`.
 */
export default async function SwipeFlashPage({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  const { locale: raw, id } = await params;
  const locale = resolveCruisingLocale(raw);
  await requireUser(locale, `/${locale}/swipe/flash/${id}`);
  const status = await getSwipeStatus();
  const gate = await SwipeGate({ locale, status });
  if (gate) return gate;

  const onSwipeHost = (await requestWebapp()) === 'swipe';
  const base = onSwipeHost ? `/${locale}` : `/${locale}/swipe`;
  const blur = status.profile?.blurPhotos ?? false;

  let people: SeqPerson[] = [];
  let start: FlashViewerStart = { person: 0, flash: 0 };

  if (UUID.test(id)) {
    const tray = await getFlashTray().catch((error: unknown) => {
      if (isAccountIncomplete(error)) redirectToCompletion(locale, 'swipe');
      return null;
    });
    const fromTray = tray ? trayPeople(tray) : [];
    const person = fromTray.findIndex((entry) => entry.flashes.some((flash) => flash.id === id));
    if (person >= 0) {
      people = fromTray;
      start = { person, flash: fromTray[person]!.flashes.findIndex((flash) => flash.id === id) };
    } else {
      // An id outside the tray (beyond the 30 people, or a link from a chat card): the closed view.
      let closed: ClosedFlash | null = null;
      try {
        closed = await getClosedFlash(id);
      } catch (error) {
        if (isAccountIncomplete(error)) redirectToCompletion(locale, 'swipe');
        if (!isApiError(error) || error.status !== 404) throw error;
      }
      if (closed?.mine) {
        const now = Date.now();
        const live = (await listMyFlashes().catch(() => []))
          .filter((flash) => isLive(flash, now))
          // The list is newest first; the sequence is oldest first.
          .toReversed();
        const own = live.some((flash) => flash.id === id)
          ? live.map((flash) => ({
              id: flash.id,
              expiresAt: flash.expiresAt as string | null,
              once: flash.viewMode === 'ONCE',
              place: parseFlashPlace(flash.place) as FlashPlace | null,
            }))
          : [{ id, expiresAt: null as string | null, once: closed.once, place: null }];
        people = [
          {
            key: 'mine',
            // The viewer's own profile photo and nickname, from the tray's own circle.
            nickname: tray?.mine.nickname ?? null,
            verified: false,
            fromMatch: false,
            photoId: tray?.mine.photoId ?? null,
            matchId: null,
            mine: true,
            flashes: own.map((flash) => ({
              id: flash.id,
              // The author's own ONCE Flash is not opened through a gate (it is theirs), but the
              // Highlight button needs to know it: an ONCE Flash cannot be in a Destacado.
              once: flash.once,
              seen: true,
              ageHours: flash.expiresAt ? ownAgeHours(flash.expiresAt, now) : null,
              place: flash.place,
            })),
          },
        ];
        start = { person: 0, flash: own.findIndex((flash) => flash.id === id) };
      } else if (closed) {
        people = [
          {
            key: closed.id,
            nickname: closed.nickname,
            verified: closed.verified,
            fromMatch: closed.fromMatch,
            photoId: null,
            matchId: null,
            mine: false,
            flashes: [{ id: closed.id, once: closed.once, seen: closed.seen, ageHours: null }],
          },
          ...fromTray,
        ];
      }
    }
  }

  // A reply goes only to a match: the conversation is found by the nickname, as before.
  if (people.some((person) => person.fromMatch && person.nickname)) {
    const matches = await listSwipeMatches().catch(() => []);
    people = people.map((person) =>
      person.fromMatch && person.nickname
        ? {
            ...person,
            matchId:
              matches.find((match) => match.partner.nickname === person.nickname)?.id ?? null,
          }
        : person,
    );
  }

  return (
    <FlashViewer
      locale={locale}
      people={people}
      start={start}
      blur={blur}
      base={base}
      backHref={`${base}/deck`}
      fileBaseHref={`${base}/flash-file`}
      ownFileBaseHref={`${base}/flash-file/own`}
    />
  );
}
