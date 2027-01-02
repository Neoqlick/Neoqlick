import 'server-only';
import { cookies } from 'next/headers';
import { ACCESS_COOKIE } from '@/lib/auth/constants';
import { clientHeaders } from '@/lib/auth/refresh';
import { env } from '@/lib/env';
import type { AlsoOnEntry } from '@/lib/linked-profiles';
import type { SpotOsm } from '@/lib/osm';
import {
  forwardableRange,
  mediaResponseHeaders,
  proxiedStatus,
  type MediaAlbum,
  type MediaKind,
  type MediaStatus,
  type MyMedia,
  type VerificationStatus,
} from '@/lib/cruising-media';
import {
  formatBbox,
  type Bbox,
  type ContributorBadge,
  type CruisingSpotTag,
  type WeekHours,
  type CruisingLookingFor,
  type CruisingMessage,
  type CruisingReportReason,
  type CruisingSpotStatus,
  type CruisingSpotType,
  type CruisingSuspension,
  type CruisingTakedownReason,
  type SpotImportFormat,
  type SpotImportResult,
  type SpotInput,
} from '@/lib/cruising';
import type { MemberHealth as MemberHealthView } from '@/lib/cruising-safety';
import type { AlsoReportedData } from '@/lib/adult';
import type { AppLocale } from '@/i18n/routing';
import { apiFetch } from './client';
import { pageOrFirst, toPage, type Page } from './paging';
import { isApiError } from './errors';
import type { Paginated } from './types';

/** Cruising. Shapes mirror's "Shapes" and the API's cruising module. */

/** A member as named in a list or a chat: the badge and the cover photo. */
export type CruisingMemberRef = { nickname: string; verified: boolean; coverId: string | null };

export type CruisingVerification = { status: VerificationStatus; note: string | null };

export type CruisingSpotSummary = {
  id: string;
  slug: string;
  name: string;
  type: CruisingSpotType;
  lat: number;
  lng: number;
  ratingAvg: number;
  ratingCount: number;
  /** The spot has OpenStreetMap data in it. An older API leaves it out: no data. */
  osm?: boolean;
};

export type CruisingSpotPublic = Omit<CruisingSpotSummary, 'osm'> & {
  /** Where it came from and the venue's website; null for any other spot. */
  osm?: SpotOsm | null;
  countryCode: string;
  city: string;
  citySlug: string;
  description: string;
  bestTimes: string | null;
  /** An older API leaves them out. */
  tags?: CruisingSpotTag[];
  openingHours?: string | null;
  tips?: string | null;
  createdAt: string;
};

/** A member's badges and the counters they come from. */
export type CruisingContributions = {
  spotsLive: number;
  helpfulReceived: number;
  reviewsWritten: number;
};

export type CruisingReview = {
  id: string;
  rating: number;
  text: string | null;
  mine: boolean;
  /** null: "Member" (or a person without a nickname). */
  author: (CruisingMemberRef & { badges?: ContributorBadge[] }) | null;
  /** Helpful votes, and whether I gave one. */
  helpful?: { count: number; mine: boolean };
  createdAt: string;
  updatedAt: string;
};

/** A spot's busiest hours, once 10 check-ins were counted there. */
export type CruisingSpotHours = { ready: boolean; days: WeekHours };

export type CruisingStatus = {
  onboarded: boolean;
  termsVersion: string;
  acceptedTermsVersion: string | null;
  suspended: boolean;
  suspension: { reason: string | null; until: string | null } | null;
  /** Entered, current terms, not suspended. */
  allowed: boolean;
  emailAlerts: boolean;
  /** The team approved my verification photo. */
  verified: boolean;
  verification: CruisingVerification;
  /** Push alerts for favourites (default on). */
  favoriteAlerts: boolean;
  /** The daily email about favourites, without push (default off). */
  favoriteEmails: boolean;
  /** Let the people I talk to call me (absent from an older API: on). */
  callsOn?: boolean;
  /** The VAPID key browsers subscribe with; null while notifications are off. */
  pushPublicKey: string | null;
  /** The onboarding tour was finished or skipped. */
  onboardingDone?: boolean;
  /** the account's language (Cruising's emails and push texts). */
  locale?: AppLocale;
  /** Null until a nickname is set. */
  profile: {
    nickname: string;
    bio: string;
    country: string | null;
    lookingFor: CruisingLookingFor[];
    showAge: boolean;
    verified: boolean;
    badges?: ContributorBadge[];
    contributions?: CruisingContributions;
  } | null;
};

export type CruisingPlaces = {
  countries: {
    countryCode: string;
    count: number;
    cities: {
      city: string;
      citySlug: string;
      count: number;
      /** Its LIVE spots that are indexable: a description of 40 characters or more, or a review. */
      indexableCount: number;
    }[];
  }[];
};

export type CruisingCity = {
  countryCode: string;
  city: string;
  citySlug: string;
  /** The city's LIVE spots that are indexable, all of them, not only the `items` listed. */
  indexableCount: number;
  /**
   * The whole city, not only the `items` listed (the best rated 200): its LIVE spots, their LIVE
   * reviews and the spots of each type. An API older than the fields leaves them out.
   */
  count?: number;
  reviewCount?: number;
  typeCounts?: Partial<Record<CruisingSpotType, number>>;
  /** `ratingCount` is the LIVE reviews; `descriptionLength` is of the trimmed text, not the text. */
  items: (CruisingSpotSummary & { descriptionLength: number })[];
};

export type CruisingSitemapItem = {
  slug: string;
  countryCode: string;
  citySlug: string;
  /** Characters of the description, without edge blanks. */
  descriptionLength: number;
  /** LIVE reviews. */
  reviewCount: number;
  /** The day (YYYY-MM-DD) of the last change of the page's content: the spot or a LIVE review. */
  updatedAt: string;
};

/**
 * A spot I proposed. The API's list names the fields above; `lat`, `lng`, `description` and
 * `bestTimes` are read when it sends them, to fill the edit form.
 */
export type MyCruisingSpot = {
  id: string;
  slug: string;
  name: string;
  type: CruisingSpotType;
  status: CruisingSpotStatus;
  rejectReason: string | null;
  countryCode: string;
  city: string;
  ratingAvg: number;
  ratingCount: number;
  createdAt: string;
  lat?: number;
  lng?: number;
  description?: string;
  bestTimes?: string | null;
  tags?: CruisingSpotTag[];
  openingHours?: string | null;
  tips?: string | null;
};

// ---- Public ------------------------------------------------------------------------------------

/**
 * The LIVE spots in a box (up to 500), of a type and rated at least `minRating` when given. The
 * visitor's address is forwarded for the API's limit.
 */
export function listCruisingSpots(
  box: Bbox,
  type?: CruisingSpotType | null,
  minRating?: number | null,
  tags: readonly CruisingSpotTag[] = [],
) {
  return apiFetch<{ items: CruisingSpotSummary[]; truncated: boolean }>('/cruising/spots', {
    query: { bbox: formatBbox(box), type, minRating, tags: tags.length ? tags.join(',') : null },
    forwardClientIp: true,
  });
}

/** The whole world as a grid box: where the map's first view is worked out. */
const WORLD_BOX: Bbox = { minLng: -180, minLat: -90, maxLng: 180, maxLat: 90 };

/**
 * Up to 500 LIVE spots of the whole world, cached like the places lists, only to find where the
 * map opens. Public data, no visitor address and no position: the same call every visitor makes.
 * It gets 2 seconds: the page can't wait on it. Null when the API doesn't answer in time, and
 * then the map opens on the world.
 */
export async function getCruisingOverview(): Promise<{
  items: CruisingSpotSummary[];
  truncated: boolean;
} | null> {
  try {
    return await apiFetch<{ items: CruisingSpotSummary[]; truncated: boolean }>('/cruising/spots', {
      query: { bbox: formatBbox(WORLD_BOX) },
      revalidate: 300,
      signal: AbortSignal.timeout(2000),
    });
  } catch {
    return null;
  }
}

/** A city a search found; the map fits itself to `bbox` (`[minLng, minLat, maxLng, maxLat]`). */
export type CruisingPlaceMatch = {
  countryCode: string;
  city: string;
  citySlug: string;
  count: number;
  bbox: [number, number, number, number];
};

export type CruisingSearch = { places: CruisingPlaceMatch[]; spots: CruisingSpotSummary[] };

/** Cities and spots by text (2-60 characters), up to 8 of each. Public; the address is forwarded. */
export function searchCruising(text: string) {
  return apiFetch<CruisingSearch>('/cruising/search', {
    query: { q: text },
    forwardClientIp: true,
  });
}

/** The spots of a grid box with someone there now; only for a member who has entered. */
export async function listCruisingActive(box: Bbox): Promise<{ spotId: string; here: number }[]> {
  return (
    await apiFetch<{ items: { spotId: string; here: number }[] }>('/cruising/active', {
      query: { bbox: formatBbox(box) },
      auth: 'required',
    })
  ).items;
}

/** A LIVE spot by its slug, or null (HTTP 404). */
export async function getCruisingSpot(slug: string): Promise<CruisingSpotPublic | null> {
  try {
    return await apiFetch<CruisingSpotPublic>(`/cruising/spots/${encodeURIComponent(slug)}`, {
      revalidate: 60,
    });
  } catch (error) {
    if (isApiError(error) && error.status === 404) return null;
    throw error;
  }
}

/** The whole call may take this long: the fetch cache's lock can outlast the abort signal. */
const PORTAL_PLACES_LIMIT_MS = 2000;

/** After a failure the API isn't asked again for this long, so a hanging API can't slow every request. */
const PORTAL_PLACES_PAUSE_MS = 20_000;

let portalPlacesPausedUntil = 0;

/**
 * The places list for the portal's home: public, cached like the other callers, no visitor
 * headers, a hard 2 seconds for the whole call. Null when the API fails or is slow, and then it
 * isn't asked again for 20 seconds: the block is left out meanwhile.
 */
export async function getPortalPlaces(): Promise<CruisingPlaces | null> {
  if (Date.now() < portalPlacesPausedUntil) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const request = apiFetch<CruisingPlaces>('/cruising/places', {
      revalidate: 300,
      signal: AbortSignal.timeout(PORTAL_PLACES_LIMIT_MS),
    });
    // If the timer wins, the request's later rejection must not go unhandled.
    request.catch(() => undefined);
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), PORTAL_PLACES_LIMIT_MS);
    });
    return await Promise.race([request, timeout]);
  } catch {
    portalPlacesPausedUntil = Date.now() + PORTAL_PLACES_PAUSE_MS;
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function getCruisingPlaces() {
  return apiFetch<CruisingPlaces>('/cruising/places', { revalidate: 300 });
}

/** The LIVE spots of a city, or null when it has none (HTTP 404). */
export async function getCruisingCity(
  countryCode: string,
  citySlug: string,
): Promise<CruisingCity | null> {
  try {
    return await apiFetch<CruisingCity>(
      `/cruising/places/${encodeURIComponent(countryCode)}/${encodeURIComponent(citySlug)}`,
      { revalidate: 300 },
    );
  } catch (error) {
    if (isApiError(error) && error.status === 404) return null;
    throw error;
  }
}

export async function listCruisingSitemap(): Promise<CruisingSitemapItem[]> {
  return (
    await apiFetch<{ items: CruisingSitemapItem[] }>('/cruising/sitemap', { revalidate: 300 })
  ).items;
}

export function requestCruisingTakedown(input: {
  email: string;
  spotLink?: string;
  mediaRef?: string;
  reason: CruisingTakedownReason;
  details: string;
  /** Any of Cruising's seven languages: the language of its emails. */
  locale: AppLocale;
  website?: string;
}) {
  return apiFetch<{ id: string }>('/cruising/takedown', {
    method: 'POST',
    body: input,
    forwardClientIp: true,
  });
}

// ---- Members -----------------------------------------------------------------------------------

export function getCruisingStatus() {
  return apiFetch<CruisingStatus>('/cruising/me', { auth: 'required' });
}

export function onboardCruising(input: {
  acceptTerms: true;
  consentSpecialData: true;
  termsVersion: string;
}) {
  return apiFetch<CruisingStatus>('/cruising/me', { method: 'PUT', body: input, auth: 'required' });
}

/** My Cruising settings (PATCH /cruising/profile): email alerts now, the profile. */
export function updateCruisingProfile(input: {
  emailAlerts?: boolean;
  /** Push alerts for favourites and the daily email about them. */
  favoriteAlerts?: boolean;
  favoriteEmails?: boolean;
  /** The name is the account's username: not sent from here. */
  bio?: string;
  country?: string | null;
  lookingFor?: CruisingLookingFor[];
  showAge?: boolean;
  /** The tour finished or skipped (true) or reopened (false). */
  onboardingDone?: boolean;
  /** Let the people I talk to call me. */
  callsOn?: boolean;
}) {
  return apiFetch<CruisingStatus>('/cruising/profile', {
    method: 'PATCH',
    body: input,
    auth: 'required',
  });
}

export async function listMyCruisingSpots(): Promise<MyCruisingSpot[]> {
  return (await apiFetch<{ items: MyCruisingSpot[] }>('/cruising/me/spots', { auth: 'required' }))
    .items;
}

export function createCruisingSpot(input: SpotInput) {
  return apiFetch<{ id: string; slug: string; status: 'PENDING' }>('/cruising/spots', {
    method: 'POST',
    body: input,
    auth: 'required',
  });
}

export function updateCruisingSpot(id: string, input: Partial<SpotInput>) {
  return apiFetch<{ id: string; slug: string; status: CruisingSpotStatus }>(
    `/cruising/spots/${encodeURIComponent(id)}`,
    { method: 'PATCH', body: input, auth: 'required' },
  );
}

export function deleteCruisingSpot(id: string) {
  return apiFetch<void>(`/cruising/spots/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    auth: 'required',
  });
}

/** Reviews of a LIVE spot; only for a member who has entered. */
export function listCruisingReviews(spotId: string, page = 1, pageSize = 20) {
  return apiFetch<Paginated<CruisingReview>>(
    `/cruising/spots/${encodeURIComponent(spotId)}/reviews`,
    { auth: 'required', query: { page, pageSize } },
  );
}

export function saveCruisingReview(spotId: string, input: { rating: number; text?: string }) {
  return apiFetch<CruisingReview>(`/cruising/spots/${encodeURIComponent(spotId)}/review`, {
    method: 'PUT',
    body: input,
    auth: 'required',
  });
}

export function deleteCruisingReview(spotId: string) {
  return apiFetch<void>(`/cruising/spots/${encodeURIComponent(spotId)}/review`, {
    method: 'DELETE',
    auth: 'required',
  });
}

/**
 * Exactly one target: a spot, a review, a profile (`nickname`), a conversation, a photo/video or,
 *, a meetup or a safety alert.
 */
export function reportCruising(input: {
  spotId?: string;
  mediaId?: string;
  roomMessageId?: string;
  meetupId?: string;
  alertId?: string;
  reviewId?: string;
  nickname?: string;
  conversationId?: string;
  reason: CruisingReportReason;
  details?: string;
}) {
  return apiFetch<void>('/cruising/reports', { method: 'POST', body: input, auth: 'required' });
}

// ---- Members, check-ins, messages and blocks ------------------------------------------

export type CruisingMember = {
  nickname: string;
  bio: string;
  country: string | null;
  lookingFor: CruisingLookingFor[];
  /** null unless the member shows it. */
  age: number | null;
  memberSince: string;
  verified: boolean;
  coverId: string | null;
  /** Only when the member shows it. */
  health?: MemberHealthView | null;
  badges?: ContributorBadge[];
  contributions?: CruisingContributions;
  /** I winked at them in the last day. */
  winked?: boolean;
  /** "Also on ...": the other app's profile, only when both switches are on (absent from an older API). */
  alsoOn?: AlsoOnEntry[];
};

export type CruisingCheckIn = {
  spot: { id: string; slug: string; name: string };
  anonymous: boolean;
  expiresAt: string;
};

export type CruisingPresence = {
  /** Includes anonymous check-ins and mine. */
  count: number;
  members: { nickname: string; since: string; verified: boolean; coverId: string | null }[];
};

export type CruisingConversation = {
  id: string;
  partner: CruisingMemberRef;
  lastMessage: { text: string; mine: boolean; at: string } | null;
  /** A flag or a count of unread messages. */
  unread: boolean | number;
  /** Both have written here, so a video call may start (absent from an older API: no button). */
  canCall?: boolean;
  createdAt: string;
};

export type { CruisingMessage };

/** A member's profile, or null when unknown, blocked either way or suspended (HTTP 404). */
export async function getCruisingMember(nickname: string): Promise<CruisingMember | null> {
  try {
    return await apiFetch<CruisingMember>(`/cruising/members/${encodeURIComponent(nickname)}`, {
      auth: 'required',
    });
  } catch (error) {
    if (isApiError(error) && error.status === 404) return null;
    throw error;
  }
}

/** What a member gave the directory, for their profile's tabs (profile pages). */
export type CruisingMemberActivity = {
  /** Their LIVE reviews of LIVE spots, newest first (up to 20). */
  reviews: {
    id: string;
    rating: number;
    text: string | null;
    createdAt: string;
    helpful: number;
    spot: { slug: string; name: string; city: string; countryCode: string };
  }[];
  /** The spots they proposed that are LIVE, newest first (up to 20). */
  spots: (CruisingSpotSummary & { city: string; countryCode: string })[];
};

/** A member's reviews and LIVE spots, or null when the profile isn't there (HTTP 404). */
export async function getCruisingMemberActivity(
  nickname: string,
): Promise<CruisingMemberActivity | null> {
  try {
    return await apiFetch<CruisingMemberActivity>(
      `/cruising/members/${encodeURIComponent(nickname)}/activity`,
      { auth: 'required' },
    );
  } catch (error) {
    if (isApiError(error) && error.status === 404) return null;
    throw error;
  }
}

/** My active check-in, or null. */
export async function getMyCruisingCheckIn(): Promise<CruisingCheckIn | null> {
  return (
    (await apiFetch<CruisingCheckIn | null>('/cruising/check-in', { auth: 'required' })) ?? null
  );
}

export function createCruisingCheckIn(input: {
  spotId: string;
  hours: 1 | 2 | 3;
  anonymous: boolean;
}) {
  return apiFetch<CruisingCheckIn>('/cruising/check-ins', {
    method: 'POST',
    body: input,
    auth: 'required',
  });
}

export function endCruisingCheckIn() {
  return apiFetch<void>('/cruising/check-in', { method: 'DELETE', auth: 'required' });
}

// ---- Favourites and notifications ---------------------------------------

export type CruisingFavorite = { spot: CruisingSpotSummary; here: number; savedAt: string };

export type CruisingFavoritesPage = Page<CruisingFavorite>;

/** A page of my favourites whose spot is LIVE, newest first, with "N here now". */
export function listCruisingFavoritesPage(after?: string): Promise<CruisingFavoritesPage> {
  return pageOrFirst(
    async (cursor) =>
      toPage(
        await apiFetch<{ items: CruisingFavorite[]; nextCursor?: string | null }>(
          '/cruising/favorites',
          { query: { after: cursor }, auth: 'required' },
        ),
      ),
    after,
  );
}

/** The newest page of my favourites (what a suggestion list needs to leave out the saved ones). */
export async function listCruisingFavorites(): Promise<CruisingFavorite[]> {
  return (await listCruisingFavoritesPage()).items;
}

/** Whether a spot is one of my favourites, however many I have: one read of that spot. */
export async function isCruisingFavorite(spotId: string): Promise<boolean> {
  const answer = await apiFetch<{ saved: boolean }>(
    `/cruising/favorites/${encodeURIComponent(spotId)}`,
    { auth: 'required' },
  );
  return answer.saved;
}

/** Saves a LIVE spot or removes it; both idempotent. */
export function setCruisingFavorite(spotId: string, on: boolean) {
  return apiFetch<void>(`/cruising/favorites/${encodeURIComponent(spotId)}`, {
    method: on ? 'PUT' : 'DELETE',
    auth: 'required',
  });
}

// ---- Busiest hours and helpful reviews -----------------------------

/** A LIVE spot's busiest hours; only for a member who has entered. */
export function getCruisingSpotHours(spotId: string) {
  return apiFetch<CruisingSpotHours>(`/cruising/spots/${encodeURIComponent(spotId)}/hours`, {
    auth: 'required',
  });
}

/** Marks a review helpful or takes it back (`400` on my own review); both idempotent. */
export function setCruisingReviewHelpful(reviewId: string, on: boolean) {
  return apiFetch<void>(`/cruising/reviews/${encodeURIComponent(reviewId)}/helpful`, {
    method: on ? 'PUT' : 'DELETE',
    auth: 'required',
  });
}

/** Who is at a spot now; only for a member who has entered. */
export function getCruisingPresence(spotId: string) {
  return apiFetch<CruisingPresence>(`/cruising/spots/${encodeURIComponent(spotId)}/presence`, {
    auth: 'required',
  });
}

export async function listCruisingConversations(): Promise<CruisingConversation[]> {
  return (
    await apiFetch<{ items: CruisingConversation[] }>('/cruising/conversations', {
      auth: 'required',
    })
  ).items;
}

/** Opens the conversation with a member, or returns the existing one. */
export function openCruisingConversation(nickname: string) {
  return apiFetch<{ id: string }>('/cruising/conversations', {
    method: 'POST',
    body: { nickname },
    auth: 'required',
  });
}

/** The last 100 messages, or those after `after` (an ISO time); marks them read. */
export async function listCruisingMessages(
  conversationId: string,
  after?: string,
): Promise<CruisingMessage[]> {
  return (
    await apiFetch<{ items: CruisingMessage[] }>(
      `/cruising/conversations/${encodeURIComponent(conversationId)}/messages`,
      { auth: 'required', query: { after } },
    )
  ).items;
}

export function sendCruisingMessage(conversationId: string, text: string) {
  return apiFetch<CruisingMessage>(
    `/cruising/conversations/${encodeURIComponent(conversationId)}/messages`,
    { method: 'POST', body: { text }, auth: 'required' },
  );
}

/** Deletes the conversation for both. */
export function leaveCruisingConversation(conversationId: string) {
  return apiFetch<void>(`/cruising/conversations/${encodeURIComponent(conversationId)}`, {
    method: 'DELETE',
    auth: 'required',
  });
}

/** Deletes the conversation and blocks the person both ways. */
export function blockCruisingConversation(conversationId: string) {
  return apiFetch<void>(`/cruising/conversations/${encodeURIComponent(conversationId)}/block`, {
    method: 'POST',
    auth: 'required',
  });
}

export function blockCruisingMember(nickname: string) {
  return apiFetch<void>('/cruising/blocks', {
    method: 'POST',
    body: { nickname },
    auth: 'required',
  });
}

// ---- Admin -------------------------------------------------------------------------------------

type Person = { id: string; name: string; email: string };

export type AdminCruisingOverview = {
  members: number;
  pendingSpots: number;
  liveSpots: number;
  openReports: number;
  openTakedowns: number;
  reviews: number;
  suspended: number;
  activeCheckIns?: number;
  conversations?: number;
  newMedia?: number;
  liveMedia?: number;
  pendingVerifications?: number;
};

export type AdminCruisingSpot = {
  id: string;
  slug: string;
  name: string;
  type: CruisingSpotType;
  status: CruisingSpotStatus;
  lat: number;
  lng: number;
  countryCode: string;
  city: string;
  description: string;
  bestTimes: string | null;
  tags?: CruisingSpotTag[];
  openingHours?: string | null;
  tips?: string | null;
  rejectReason: string | null;
  ratingAvg: number;
  ratingCount: number;
  createdBy: { userId: string; name: string; email: string } | null;
  openReports: number;
  createdAt: string;
};

/**
 * A report as the team sees it. The API gives `target` (the spot, the review with its spot, or the
 * saved transcript) and the people with their report counts; whatever is missing is left out.
 */
export type AdminCruisingReport = {
  id: string;
  targetType:
    'SPOT' | 'REVIEW' | 'PROFILE' | 'CONVERSATION' | 'MEDIA' | 'MEETUP' | 'ALERT' | 'ROOM_MESSAGE';
  reason: CruisingReportReason;
  details: string | null;
  status: 'OPEN' | 'DISMISSED' | 'ACTIONED';
  createdAt: string;
  target?: unknown;
  /** A conversation report's saved chat, when the API gives it beside `target`. */
  transcript?: unknown;
  reporter?: (Partial<Person> & { userId?: string; reports?: number }) | null;
  reported?:
    | (Partial<Person> & {
        userId?: string;
        reports?: number;
        verified?: boolean;
        /** Reported in other 18+ apps too. */
        alsoReported?: AlsoReportedData;
        /** When the person's mute from the city rooms ends (null: not muted or for good). */
        roomMutedUntil?: string | null;
      })
    | null;
};

/** A photo or video as a report or a removal request names it. */
export type MediaTarget = { id: string; ref: string; kind: MediaKind; status: MediaStatus };

export type AdminCruisingTakedown = {
  id: string;
  email: string;
  spotLink: string | null;
  mediaRef?: string | null;
  media?: MediaTarget | null;
  reason: string;
  details: string;
  /** Any of Cruising's seven languages: the language of its emails. */
  locale: AppLocale;
  status: 'OPEN' | 'REMOVED' | 'CLOSED';
  response: string | null;
  createdAt: string;
  spot?: { id: string; slug: string; name: string; status: CruisingSpotStatus } | null;
};

export type AdminCruisingSuspension = {
  userId: string;
  name: string;
  email: string;
  nickname: string | null;
  reason: string | null;
  /** null: for good. */
  until: string | null;
  suspendedAt: string | null;
  verified?: boolean;
};

export type AdminMediaOwner = {
  userId: string;
  name: string;
  email: string;
  nickname: string | null;
  verified: boolean;
  suspended: boolean;
};

export type AdminMedia = MediaTarget & {
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
  failure: string | null;
  reviewedAt: string | null;
  createdAt: string;
  openReports: number;
  owner: AdminMediaOwner;
};

export function getAdminCruisingOverview() {
  return apiFetch<AdminCruisingOverview>('/admin/cruising/overview', { auth: 'required' });
}

export async function listAdminCruisingSpots(
  status: CruisingSpotStatus,
  q?: string,
): Promise<AdminCruisingSpot[]> {
  return (
    await apiFetch<{ items: AdminCruisingSpot[] }>('/admin/cruising/spots', {
      auth: 'required',
      query: { status, q },
    })
  ).items;
}

export function patchAdminCruisingSpot(id: string, input: Partial<SpotInput>) {
  return apiFetch<void>(`/admin/cruising/spots/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: input,
    auth: 'required',
  });
}

/** A team spot: LIVE at once, or PENDING with `publish: false`. */
export function createAdminCruisingSpot(input: SpotInput & { publish: boolean }) {
  return apiFetch<{ id: string; slug: string; status: 'LIVE' | 'PENDING' }>(
    '/admin/cruising/spots',
    { method: 'POST', body: input, auth: 'required' },
  );
}

/** Imports a CSV or GeoJSON file of spots, or answers what it would do (`dryRun`). */
export function importAdminCruisingSpots(input: {
  format: SpotImportFormat;
  content: string;
  publish: boolean;
  dryRun: boolean;
}) {
  return apiFetch<SpotImportResult>('/admin/cruising/spots/import', {
    method: 'POST',
    body: input,
    auth: 'required',
  });
}

export function approveCruisingSpot(id: string) {
  return apiFetch<void>(`/admin/cruising/spots/${encodeURIComponent(id)}/approve`, {
    method: 'POST',
    auth: 'required',
  });
}

export function hideCruisingSpot(id: string) {
  return apiFetch<void>(`/admin/cruising/spots/${encodeURIComponent(id)}/hide`, {
    method: 'POST',
    auth: 'required',
  });
}

export function rejectCruisingSpot(id: string, reason: string) {
  return apiFetch<void>(`/admin/cruising/spots/${encodeURIComponent(id)}/reject`, {
    method: 'POST',
    body: { reason },
    auth: 'required',
  });
}

export async function listAdminCruisingReports(
  status: AdminCruisingReport['status'],
): Promise<AdminCruisingReport[]> {
  return (
    await apiFetch<{ items: AdminCruisingReport[] }>('/admin/cruising/reports', {
      auth: 'required',
      query: { status },
    })
  ).items;
}

export function dismissCruisingReport(id: string) {
  return apiFetch<void>(`/admin/cruising/reports/${encodeURIComponent(id)}/dismiss`, {
    method: 'POST',
    auth: 'required',
  });
}

export function actOnCruisingReport(
  id: string,
  input: {
    remove: boolean;
    suspend: CruisingSuspension | null;
    reason?: string;
    withdrawVerification?: boolean;
  },
) {
  return apiFetch<void>(`/admin/cruising/reports/${encodeURIComponent(id)}/action`, {
    method: 'POST',
    body: input,
    auth: 'required',
  });
}

export async function listAdminCruisingTakedowns(
  status: AdminCruisingTakedown['status'],
): Promise<AdminCruisingTakedown[]> {
  return (
    await apiFetch<{ items: AdminCruisingTakedown[] }>('/admin/cruising/takedowns', {
      auth: 'required',
      query: { status },
    })
  ).items;
}

export function decideCruisingTakedown(id: string, remove: boolean, response?: string) {
  return apiFetch<void>(`/admin/cruising/takedowns/${encodeURIComponent(id)}`, {
    method: 'POST',
    body: { remove, response },
    auth: 'required',
  });
}

export async function listAdminCruisingSuspensions(): Promise<AdminCruisingSuspension[]> {
  const result = await apiFetch<AdminCruisingSuspension[] | { items: AdminCruisingSuspension[] }>(
    '/admin/cruising/suspensions',
    { auth: 'required' },
  );
  return Array.isArray(result) ? result : result.items;
}

export function liftCruisingSuspension(userId: string) {
  return apiFetch<void>(`/admin/cruising/users/${encodeURIComponent(userId)}/suspension`, {
    method: 'DELETE',
    auth: 'required',
  });
}

// ---- Verification and media -------------------------------------------------------------

export type MyMediaList = {
  items: MyMedia[];
  verification: CruisingVerification;
};

export function getMyCruisingMedia() {
  return apiFetch<MyMediaList>('/cruising/media', { auth: 'required' });
}

/** A photo (shrunk in the browser); videos go through the upload route handler instead. */
export function uploadCruisingPhoto(file: File) {
  const form = new FormData();
  form.set('file', file, file.name || 'photo.jpg');
  form.set('consent', 'true');
  return apiFetch<MyMedia>('/cruising/media', {
    method: 'POST',
    body: form,
    auth: 'required',
    signal: AbortSignal.timeout(30_000),
  });
}

export function updateCruisingMedia(
  id: string,
  input: { cover?: true; position?: number; album?: MediaAlbum },
) {
  return apiFetch<void>(`/cruising/media/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: input,
    auth: 'required',
  });
}

export function deleteCruisingMedia(id: string) {
  return apiFetch<void>(`/cruising/media/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    auth: 'required',
  });
}

export type CruisingMemberMedia = {
  id: string;
  ref: string;
  kind: MediaKind;
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
  cover: boolean;
  /** PRIVATE items only come back to the person they were shared with. */
  album?: MediaAlbum;
};

/** The LIVE photos and videos of a member, or [] when the profile isn't there (HTTP 404). */
export async function listCruisingMemberMedia(nickname: string): Promise<CruisingMemberMedia[]> {
  try {
    return (
      await apiFetch<{ items: CruisingMemberMedia[] }>(
        `/cruising/members/${encodeURIComponent(nickname)}/media`,
        { auth: 'required' },
      )
    ).items;
  } catch (error) {
    if (isApiError(error) && error.status === 404) return [];
    throw error;
  }
}

/**
 * A file from the API (a photo, a video, a poster, a verification photo) for the browser, as the
 * signed-in person. It is streamed, never buffered, and the browser's `Range` goes along so a
 * video can seek (HTTP 206). The browser never calls the API itself (BFF).
 */
export async function fetchCruisingFile(path: string, request: Request): Promise<Response> {
  const token = (await cookies()).get(ACCESS_COOKIE)?.value;
  if (!token) return new Response(null, { status: 401 });
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  const range = forwardableRange(request.headers.get('range'));
  if (range) headers.Range = range;
  // The wait is for the API's answer; the body then streams for as long as the person watches.
  const controller = new AbortController();
  const abort = () => controller.abort();
  request.signal.addEventListener('abort', abort);
  const timer = setTimeout(abort, 15_000);
  let upstream: Response;
  try {
    upstream = await fetch(`${env.API_URL}${path}`, {
      headers,
      cache: 'no-store',
      signal: controller.signal,
    });
  } catch {
    return new Response(null, { status: 502 });
  } finally {
    clearTimeout(timer);
  }
  const status = proxiedStatus(upstream.status);
  if (status !== upstream.status || !upstream.body) {
    await upstream.body?.cancel().catch(() => undefined);
    return new Response(null, { status, headers: { 'Cache-Control': 'private, no-store' } });
  }
  return new Response(upstream.body, { status, headers: mediaResponseHeaders(upstream.headers) });
}

/**
 * Streams a video upload to the API: the browser's multipart body goes through as it arrives
 * (`duplex: 'half'`), never held in memory. The `Content-Type` carries the multipart boundary.
 */
export async function streamCruisingUpload(request: Request): Promise<Response> {
  const token = (await cookies()).get(ACCESS_COOKIE)?.value;
  if (!token) return Response.json({ error: 'unauthorized' }, { status: 401 });
  const headers: Record<string, string> = {
    ...clientHeaders(request.headers),
    Authorization: `Bearer ${token}`,
    'Content-Type': request.headers.get('content-type') ?? 'multipart/form-data',
  };
  const length = request.headers.get('content-length');
  if (length) headers['Content-Length'] = length;
  let upstream: Response;
  try {
    upstream = await fetch(`${env.API_URL}/cruising/media`, {
      method: 'POST',
      headers,
      body: request.body,
      // Node's fetch needs this to send a stream.
      duplex: 'half',
      cache: 'no-store',
      // 100 MB on a slow connection, plus the video's processing on the API's side.
      signal: AbortSignal.timeout(10 * 60_000),
    } as RequestInit & { duplex: 'half' });
  } catch {
    return Response.json({ error: 'unavailable' }, { status: 502 });
  }
  const body = await upstream.text();
  return new Response(body || null, {
    status: upstream.status,
    headers: {
      'Content-Type': upstream.headers.get('content-type') ?? 'application/json',
      'Cache-Control': 'no-store',
    },
  });
}

// ---- Admin ------------------------------------------------------------------------------

export async function listAdminCruisingMedia(
  queue: 'new' | 'hidden' | 'all',
): Promise<AdminMedia[]> {
  return (
    await apiFetch<{ items: AdminMedia[] }>('/admin/cruising/media', {
      auth: 'required',
      query: { queue },
    })
  ).items;
}

export function markCruisingMediaReviewed(id: string) {
  return apiFetch<void>(`/admin/cruising/media/${encodeURIComponent(id)}/reviewed`, {
    method: 'POST',
    auth: 'required',
  });
}

export function removeCruisingMedia(
  id: string,
  input: {
    reason: string;
    blockHash: boolean;
    suspend: CruisingSuspension | null;
    withdrawVerification: boolean;
  },
) {
  return apiFetch<void>(`/admin/cruising/media/${encodeURIComponent(id)}/remove`, {
    method: 'POST',
    body: input,
    auth: 'required',
  });
}
