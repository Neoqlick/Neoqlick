/**
 * The one predicate of "this person may open this Flash now": the
 * circles, the closed view, the opening, the serving and the export all read it, so what is listed
 * is what can be opened. Pure builders of Prisma filters: nothing here reads the database.
 */
import type { Prisma, SwipeGender, SwipeProfile } from '../../generated/prisma/client.js';
import { activeWhere } from '../adult/adult.repository.js';
import { notSuspended } from './swipe.repository.js';
import { birthYearsFor } from './swipe-profile.rules.js';

/** The viewer's own filters, the ones the deck applies. */
export interface CircleViewer {
  id: string;
  seeking: SwipeGender[];
  birthYears?: { from: number; to: number };
  country?: string;
}

/** The viewer as the deck's filters see them, from their profile. */
export function circleViewerOf(
  userId: string,
  profile: Pick<SwipeProfile, 'seeking' | 'ageMin' | 'ageMax' | 'sameCountry' | 'country'>,
  now: Date,
): CircleViewer {
  return {
    id: userId,
    seeking: profile.seeking,
    birthYears: birthYearsFor(profile.ageMin, profile.ageMax, now),
    country: profile.sameCountry && profile.country ? profile.country : undefined,
  };
}

/**
 * Whether an `ONCE` Flash the viewer already had served stays in the predicate. The circles, the
 * closed view and the opening leave it out (a second look never exists); the export keeps it (it is
 * something the person opened and may take with them).
 */
export type SeenOnce = 'EXCLUDE' | 'INCLUDE';

/**
 * What an owner needs to be seen at all, as a filter on the owner: an active
 * account that entered Swipe (any version of the terms: a new one hides nothing), a nickname,
 * not suspended in Swipe or by a shared suspension, and no block either way with the viewer. A
 * suspension hides the Flash on the next read, whatever a job has done. The verification is a
 * badge: nothing here reads it.
 */
export function visibleOwner(viewerId: string, now: Date): Prisma.UserWhereInput {
  return {
    isActive: true,
    adultSuspensions: { none: activeWhere(now) },
    swipeBlocksMade: { none: { blockedId: viewerId } },
    swipeBlocksGot: { none: { blockerId: viewerId } },
    swipeProfile: { is: { AND: [{ nickname: { not: null } }, notSuspended(now)] } },
  };
}

/** Neither of the two reported the other from a card (`reportedAt`): the pair is clear. */
export function reportedPairWith(viewerId: string): Prisma.UserWhereInput {
  return {
    swipePersonVotesMade: { none: { ownerId: viewerId, reportedAt: { not: null } } },
    swipePersonVotesGot: { none: { voterId: viewerId, reportedAt: { not: null } } },
  };
}

export function matchedWith(viewerId: string): Prisma.UserWhereInput {
  return {
    OR: [
      { swipeMatchesA: { some: { userBId: viewerId } } },
      { swipeMatchesB: { some: { userAId: viewerId } } },
    ],
  };
}

/** The `DECK` rule: the viewer's own filters fit the owner, whether or not they have photos. */
export function deckOwner(viewer: CircleViewer): Prisma.UserWhereInput {
  const profile: Prisma.SwipeProfileWhereInput[] = [];
  if (viewer.seeking.length > 0) profile.push({ gender: { in: viewer.seeking } });
  if (viewer.birthYears) {
    profile.push({ birthYear: { gte: viewer.birthYears.from, lte: viewer.birthYears.to } });
  }
  if (viewer.country) profile.push({ country: viewer.country });
  return profile.length > 0 ? { swipeProfile: { is: { AND: profile } } } : {};
}

/**
 * What the viewer's own view of the Flash takes away: one they reported (reporting hides it for
 * them), and an `ONCE` one the file was already served for.
 */
function ownView(viewerId: string, seen: SeenOnce): Prisma.SwipeFlashWhereInput[] {
  const out: Prisma.SwipeFlashWhereInput[] = [
    { views: { none: { viewerId, reportedAt: { not: null } } } },
  ];
  if (seen === 'EXCLUDE') {
    out.push({
      NOT: { viewMode: 'ONCE', views: { some: { viewerId, servedAt: { not: null } } } },
    });
  }
  return out;
}

/** A Flash that is live, in time and somebody else's. */
function othersLive(viewerId: string, now: Date): Prisma.SwipeFlashWhereInput {
  return { status: 'LIVE', expiresAt: { gt: now }, ownerId: { not: viewerId } };
}

/**
 * The Flashes of the viewer's matches, first in the circles: `MATCHES` needs only the match, `DECK`
 * also needs the viewer's filters to fit the owner; both need a block-free pair, an owner in good
 * standing and a view the viewer has not taken away.
 */
export function matchedBranch(
  viewer: CircleViewer,
  now: Date,
  seen: SeenOnce,
): Prisma.SwipeFlashWhereInput {
  return {
    ...othersLive(viewer.id, now),
    AND: [
      { owner: visibleOwner(viewer.id, now) },
      { owner: matchedWith(viewer.id) },
      { OR: [{ audience: 'MATCHES' }, { audience: 'DECK', owner: deckOwner(viewer) }] },
      ...ownView(viewer.id, seen),
    ],
  };
}

/** Everybody else's `DECK` Flashes whose owner the viewer's filters fit and neither reported. */
export function restBranch(
  viewer: CircleViewer,
  now: Date,
  seen: SeenOnce,
): Prisma.SwipeFlashWhereInput {
  return {
    ...othersLive(viewer.id, now),
    audience: 'DECK',
    AND: [
      { owner: visibleOwner(viewer.id, now) },
      { owner: { NOT: matchedWith(viewer.id) } },
      { owner: deckOwner(viewer) },
      // with no match, a card report in either direction takes the author out.
      { owner: reportedPairWith(viewer.id) },
      ...ownView(viewer.id, seen),
    ],
  };
}

/** The Flashes the viewer may open now (the two branches of the circles together). */
export function viewableFlashWhere(
  viewer: CircleViewer,
  now: Date,
  seen: SeenOnce,
): Prisma.SwipeFlashWhereInput {
  return { OR: [matchedBranch(viewer, now, seen), restBranch(viewer, now, seen)] };
}

/** The author's own Flash they may open: live and in time, whatever else is true of them. */
export function ownLiveFlashWhere(viewerId: string, now: Date): Prisma.SwipeFlashWhereInput {
  return { ownerId: viewerId, status: 'LIVE', expiresAt: { gt: now } };
}

/**
 * The people in an author's list: the file was served to them (`listed`,
 * which a block clears), and now their account is active, not suspended (Swipe's or shared) and in
 * no block with the author, either way. `views` and the list both read this one filter, so the
 * number is the length of the list. The author's own openings are never `listed`.
 */
export function listedViewerWhere(authorId: string, now: Date): Prisma.SwipeFlashViewWhereInput {
  return {
    listed: true,
    // Served at least once: the list is ordered by that time, and a row with none is not a person who opened it.
    servedAt: { not: null },
    viewerId: { not: authorId },
    viewer: {
      isActive: true,
      adultSuspensions: { none: activeWhere(now) },
      swipeBlocksMade: { none: { blockedId: authorId } },
      swipeBlocksGot: { none: { blockerId: authorId } },
      swipeProfile: { is: notSuspended(now) },
    },
  };
}

/**
 * The ended Flashes of a Destacado that the viewer may see now (architecture 6.2.1.20 item 9): the
 * Flash is `EXPIRED` and still has its file (a hidden, held or removed one has left), the audience of
 * the Flash itself still applies (`DECK` by the viewer's filters, `MATCHES` by a match, the reported
 * pair), the owner is in good standing with no block either way, and the viewer has not reported it.
 * Nothing about a view: viewing a Destacado records nothing. The author's own are `ownEndedFlashWhere`.
 */
export function highlightFlashWhere(viewer: CircleViewer, now: Date): Prisma.SwipeFlashWhereInput {
  return {
    status: 'EXPIRED',
    storageKey: { not: null },
    ownerId: { not: viewer.id },
    reports: { none: { reporterId: viewer.id } },
    OR: [
      {
        AND: [
          { owner: visibleOwner(viewer.id, now) },
          { owner: matchedWith(viewer.id) },
          { OR: [{ audience: 'MATCHES' }, { audience: 'DECK', owner: deckOwner(viewer) }] },
        ],
      },
      {
        audience: 'DECK',
        AND: [
          { owner: visibleOwner(viewer.id, now) },
          { owner: { NOT: matchedWith(viewer.id) } },
          { owner: deckOwner(viewer) },
          { owner: reportedPairWith(viewer.id) },
        ],
      },
    ],
  };
}

/** The author's own ended Flashes that still have their file: all of them, whatever the audience. */
export function ownEndedFlashWhere(ownerId: string): Prisma.SwipeFlashWhereInput {
  return { ownerId, status: 'EXPIRED', storageKey: { not: null } };
}
