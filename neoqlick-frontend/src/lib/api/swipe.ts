import 'server-only';
import { cache } from 'react';
import { cookies } from 'next/headers';
import { ACCESS_COOKIE } from '@/lib/auth/constants';
import { env } from '@/lib/env';
import type { AlsoReportedData } from '../adult';
import type { SwipeCountry } from '../countries';
import type { AlsoOnEntry } from '../linked-profiles';
import type { HighlightCircle } from '../swipe-highlights';
import type { Interest } from '../videochat-interests';
import { apiFetch } from './client';

/** Swipe. Shapes mirror the API's swipe module. */

export const SWIPE_GENDERS = ['WOMAN', 'MAN', 'NONBINARY'] as const;
export type SwipeGender = (typeof SWIPE_GENDERS)[number];

export const SWIPE_REPORT_REASONS = [
  'MINOR',
  'NON_CONSENSUAL',
  'STOLEN',
  'ILLEGAL',
  'HARASSMENT',
  'SPAM',
  'OTHER',
] as const;
export type SwipeReportReason = (typeof SWIPE_REPORT_REASONS)[number];
export const TAKEDOWN_REASONS = ['MINOR', 'NON_CONSENSUAL', 'STOLEN', 'ILLEGAL', 'OTHER'] as const;
export type TakedownReason = (typeof TAKEDOWN_REASONS)[number];

export const SWIPE_SUSPENSIONS = ['24h', '7d', '30d', 'permanent'] as const;
export type SwipeSuspension = (typeof SWIPE_SUSPENSIONS)[number];

export type PhotoStatus = 'PENDING' | 'LIVE' | 'REJECTED' | 'HIDDEN';
export type VerificationStatus = 'NONE' | 'PENDING' | 'APPROVED' | 'REJECTED';

export { PLACE_COUNTRIES } from '../countries';
export type { SwipeCountry };
export const MIN_AGE_FILTER = 18;
export const MAX_AGE_FILTER = 99;

export type SwipeProfile = {
  nickname: string | null;
  gender: SwipeGender | null;
  seeking: SwipeGender[];
  interests: Interest[];
  bio: string | null;
  country: string | null;
  ageMin: number;
  ageMax: number;
  sameCountry: boolean;
  emailAlerts: boolean;
  blurPhotos: boolean;
  /** Save my ended Flashes to a private archive (absent from an older API). */
  keepArchive?: boolean;
  /** Let the people I talk to call me (absent from an older API: on). */
  callsOn?: boolean;
};

/**
 * One section of the profile (`PATCH /swipe/profile`): additive, every field optional. Absent is
 * unchanged; `null` clears only `bio`. A form sends all the fields of its own section and none of
 * another's. Gender, country, username and age are the account's, not here.
 */
export type SwipeProfilePatch = {
  bio?: string | null;
  interests?: Interest[];
  seeking?: SwipeGender[];
  /** Both or none. */
  ageMin?: number;
  ageMax?: number;
  sameCountry?: boolean;
  emailAlerts?: boolean;
  blurPhotos?: boolean;
  keepArchive?: boolean;
  callsOn?: boolean;
};

export type SwipeStatus = {
  onboarded: boolean;
  termsVersion: string;
  acceptedTermsVersion: string | null;
  suspended: boolean;
  suspension: { reason: string | null; until: string | null } | null;
  allowed: boolean;
  profile: SwipeProfile | null;
  verification: { status: VerificationStatus; note: string | null; hasPhoto: boolean };
  canUpload: boolean;
};

export type MyPhoto = {
  id: string;
  ref: string;
  status: PhotoStatus;
  rejectReason: string | null;
  width: number;
  height: number;
  /** In the private album: only matches see it. */
  inAlbum: boolean;
  /** Pinned as a profile highlight (LIVE album photo). */
  highlight?: boolean;
  /** The stored file still carries the mark an earlier version burned in (only on my own view). */
  watermarked?: boolean;
  createdAt: string;
};

/** A photo of a match's private album. */
export type SwipeAlbumPhoto = { id: string; ref: string; width: number; height: number };

/** One photo of a card (the API sends at most 10, newest first). */
export type SwipeCardPhoto = { id: string; ref: string; width: number; height: number };

/**
 * A card is a person. `id`, `ref`, `width` and `height` are their first photo's;
 * `photos` lists all of them. An API from before the change sends no `photos`: the card is then one
 * photo (`photos ?? [the card]`, see `cardPhotos`).
 */
export type SwipeCard = {
  id: string;
  ref: string;
  width: number;
  height: number;
  photos?: SwipeCardPhoto[];
  nickname: string;
  gender: SwipeGender | null;
  /**
   * Their age and country, shown to members (the age comes from the birth year, which is never
   * shown). An API from before the change sends neither.
   */
  age?: number | null;
  country?: string | null;
  interests: Interest[];
  bio: string | null;
  /** Their verification photo was approved by the team. */
  verified: boolean;
  /** They gave one of my photos a "love". */
  lovesYou: boolean;
  /** Their Live while they are live and the viewer may see it (absent from an older API: no ring). */
  liveId?: string | null;
};

/**
 * A person's page: what the deck's card shows, with all their live public
 * photos. Never what they look for (`seeking`). `canVote`: a vote from it would count (a live
 * photo and no match); `matchId`: a living match, to talk in; `mine`: the caller's own page.
 */
export type SwipePerson = {
  nickname: string;
  verified: boolean;
  age: number | null;
  gender: SwipeGender | null;
  country: string | null;
  interests: Interest[];
  bio: string | null;
  lovesYou: boolean;
  canVote: boolean;
  matchId: string | null;
  /** Their Live while they are live and the viewer may see it (absent from an older API: no ring). */
  liveId?: string | null;
  photos: SwipeCardPhoto[];
  /** The pinned photos of the album shelf, "Pinned photo" in the UI (absent from an older API). */
  highlights?: SwipeCardPhoto[];
  /** The person's Destacados of Flashes this viewer may see (absent from an older API). */
  flashHighlights?: HighlightCircle[];
  /** "Also on ...": the other app's profile, only when both switches are on (absent from an older API). */
  alsoOn?: AlsoOnEntry[];
  mine?: true;
};

export type SwipeWeek = { views: number; likes: number; loves: number; matches: number };
export type SwipeStats = { week: SwipeWeek; previousWeek: SwipeWeek };

export type SwipeMatch = {
  id: string;
  partner: {
    nickname: string;
    gender: SwipeGender | null;
    interests: Interest[];
    bio: string | null;
    verified: boolean;
    photoId: string | null;
    /** Their Live while they are live and the viewer may see it (absent from an older API: no ring). */
    liveId?: string | null;
    /** Live photos in their private album. */
    albumPhotos: number;
  };
  /** `liveShare` is absent from an API from before sharing a Live: the text is shown then. */
  lastMessage: { text: string; mine: boolean; at: string; liveShare?: boolean } | null;
  unread: number;
  /** Present and in the future for 48 hours on matches created from Now. */
  safetyUntil?: string | null;
  /** Both have written here, so a video call may start (absent from an older API: no button). */
  canCall?: boolean;
  createdAt: string;
};

export type SwipeMessage = {
  id: string;
  mine: boolean;
  text: string;
  flashReply?: boolean;
  /** A shared Live: the text is empty and the chat paints its card (absent from an older API). */
  liveShare?: boolean;
  createdAt: string;
};

/**
 * What a shared Live is to the reader now, computed by the API at each read: on air and open to
 * them, ended, or not available (no name, no photo, no link). A share with no card is the last.
 */
export type SwipeShareCard =
  | {
      messageId: string;
      state: 'live';
      live: {
        id: string;
        title?: string | null;
        host: { nickname: string; verified: boolean; photoId: string | null };
      };
    }
  | { messageId: string; state: 'ended'; live: { host: { nickname: string } } }
  | { messageId: string; state: 'unavailable' };

type Person = { id: string; name: string; email: string };

export type AdminSwipeOverview = {
  members: number;
  uploaders: number;
  pendingVerifications: number;
  livePhotos: number;
  openReports: number;
  openTakedowns: number;
  matches: number;
  suspended: number;
  unreviewedNowLines?: number;
  /** Recordings of Lives the team is holding (absent from an API from before them). */
  heldRecordings?: number;
  /** What the archive and the Destacados keep, against the cap (absent from an old API). */
  archive?: AdminArchiveUsage;
};

export type AdminArchiveUsage = { usedBytes: number; maxBytes: number; paused: boolean };

/** A Destacado a reported or held Flash is in. */
export type AdminHighlightRef = { id: string; title: string; hiddenByTeam: boolean };

export type AdminPhoto = {
  id: string;
  ref: string;
  status: PhotoStatus;
  rejectReason: string | null;
  width: number;
  height: number;
  inAlbum: boolean;
  createdAt: string;
  reviewedAt: string | null;
  reviewedBy: { id: string; name: string } | null;
  /** Its owner deleted it and the team keeps it until decided (absent from an old API). */
  deletedAt?: string | null;
  /** The team hid it (or a case closed with an action): only the team brings it back. */
  hiddenByTeam?: boolean;
  owner: Person & {
    memberSince: string;
    nickname: string | null;
    verifiedAt: string | null;
    hasVerificationPhoto: boolean;
    reports: number;
  };
};

export type AdminPhotoCopy = {
  id: string;
  ref: string;
  status: PhotoStatus;
  owner: { id: string; nickname: string | null };
  /** Its owner deleted it and the team keeps it (absent from an old API). */
  deletedAt?: string | null;
};

export type NowReportSnapshot = {
  availabilityId: string;
  cityId: string;
  intention: string;
  line: string | null;
  nickname: string;
  startedAt: string;
  expiresAt: string;
};

export type LiveReportSnapshot = {
  streamId: string;
  title: string;
  audience: string;
  hostNickname: string;
  startedAt: string;
  /** Set when the report is about one comment of the Live: the line with that `id` is the one. */
  commentId?: string | null;
  /** `question`: the line was a question to the host. `id` is absent from an old API. */
  transcript: Array<{ id?: string; from: string; text: string; at: string; question?: boolean }>;
};

export type AdminReport = {
  id: string;
  about?: 'PHOTO' | 'CHAT' | 'FLASH' | 'NOW' | 'LIVE';
  reason: SwipeReportReason;
  details: string | null;
  /** `liveShare`: the line shared a Live, and its text is empty. */
  transcript: Array<{
    from: 'reporter' | 'reported';
    text: string;
    at: string;
    liveShare?: boolean;
  }>;
  nowSnapshot?: NowReportSnapshot | null;
  liveSnapshot?: LiveReportSnapshot | null;
  status: 'OPEN' | 'DISMISSED' | 'ACTIONED';
  createdAt: string;
  reviewedAt: string | null;
  reviewedBy: { id: string; name: string } | null;
  confirmedAt?: string | null;
  authorityNotifiedAt?: string | null;
  photo: { id: string; ref: string; status: PhotoStatus; deletedAt?: string | null } | null;
  flash?: {
    id: string;
    ref: string;
    status: string;
    hasFile: boolean;
    /** Absent from an old API. */
    archived?: boolean;
    highlights?: AdminHighlightRef[];
  } | null;
  /** Other people's photos of the same image, for the team to look at (absent from an old API). */
  copies?: AdminPhotoCopy[];
  /** `null` once the reporter's account is deleted. */
  reporter: (Person & { nickname: string | null; dismissed?: number; decided?: number }) | null;
  reported: Person & {
    nickname: string | null;
    suspended: boolean;
    reports: number;
    /** The kept verification photo, to compare with the reported one (absent from an old API). */
    hasVerificationPhoto?: boolean;
    /** Reported in other 18+ apps too. */
    alsoReported?: AlsoReportedData;
  };
};

export type AdminTakedown = {
  id: string;
  email: string;
  photoRef: string | null;
  reason: SwipeReportReason;
  details: string;
  locale: 'es' | 'en';
  status: 'OPEN' | 'REMOVED' | 'CLOSED';
  response: string | null;
  createdAt: string;
  reviewedAt: string | null;
  reviewedBy: { id: string; name: string } | null;
  photo: {
    id: string;
    ref: string;
    status: PhotoStatus;
    owner: Person & { nickname: string | null; hasVerificationPhoto?: boolean };
  } | null;
  flash?: {
    id: string;
    ref: string;
    status: string;
    hasFile: boolean;
    owner: Person & { nickname: string | null };
  } | null;
  /** Other people's photos of the same image (absent from an old API). */
  copies?: AdminPhotoCopy[];
};

export type AdminSuspension = {
  user: Person;
  nickname: string | null;
  suspendedAt: string | null;
  until: string | null;
  reason: string | null;
};

// ---- Members ---------------------------------------------------------------------------------------

/** The member's Swipe status, read once per request (the page, the layout and a slot share it). */
export const getSwipeStatus = cache(() =>
  apiFetch<SwipeStatus>('/swipe/me', { auth: 'required', forwardClientIp: true }),
);

export function onboardSwipe(input: {
  acceptTerms: true;
  /** The art. 9 consent, including that safety measures apply across the 18+ apps. */
  consentSpecialData: true;
  termsVersion: string;
}) {
  return apiFetch<SwipeStatus>('/swipe/me', {
    method: 'PUT',
    body: input,
    auth: 'required',
    forwardClientIp: true,
  });
}

/** One section of my profile; the API answers 404 when it is older than this page. */
export function patchSwipeProfile(input: SwipeProfilePatch) {
  return apiFetch<SwipeStatus>('/swipe/profile', {
    method: 'PATCH',
    body: input,
    auth: 'required',
    forwardClientIp: true,
  });
}

/** One hidden word of mine, as typed. */
export type HiddenWord = { id: string; word: string };
export type HiddenWordsPage = { items: HiddenWord[]; next: string | null };

/** A page of 50 of my hidden words; the API answers 404 when it is older than this page. */
export function listHiddenWords(after?: string | null) {
  return apiFetch<HiddenWordsPage>('/swipe/hidden-words', {
    query: { after },
    auth: 'required',
    forwardClientIp: true,
  });
}

/** Adds words and answers them as they are kept (one that exists is accepted and changes nothing). */
export function addHiddenWords(words: string[]) {
  return apiFetch<{ items: HiddenWord[] }>('/swipe/hidden-words', {
    method: 'POST',
    body: { words },
    auth: 'required',
    forwardClientIp: true,
  });
}

/** Removes one (204, also when it is gone). */
export function removeHiddenWord(id: string) {
  return apiFetch<void>(`/swipe/hidden-words/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    auth: 'required',
    forwardClientIp: true,
  });
}

/** My own page as others see it (the home's card); an error leaves the home without it. */
export function getSwipeCard() {
  return apiFetch<SwipePerson>('/swipe/me/card', { auth: 'required', forwardClientIp: true });
}

function imageForm(file: File, album = false, crop?: string, replaces?: string): FormData {
  const form = new FormData();
  form.set('file', file, 'photo.jpg');
  if (album) form.set('album', 'true');
  // The 3:4 crop (JSON fractions of the photo), passed on as the browser sent it.
  if (crop) form.set('crop', crop);
  // One of my own photos with the old mark that this upload replaces.
  if (replaces) form.set('replaces', replaces);
  return form;
}

export function uploadSwipePhoto(file: File, album = false, crop?: string, replaces?: string) {
  return apiFetch<MyPhoto>('/swipe/photos', {
    method: 'POST',
    body: imageForm(file, album, crop, replaces),
    auth: 'required',
    forwardClientIp: true,
    signal: AbortSignal.timeout(30_000),
  });
}

export async function listMySwipePhotos(): Promise<MyPhoto[]> {
  return (
    await apiFetch<{ items: MyPhoto[] }>('/swipe/photos', {
      auth: 'required',
      forwardClientIp: true,
    })
  ).items;
}

/** Moves one of my photos into or out of the private album. */
export function moveSwipePhoto(id: string, album: boolean) {
  return apiFetch<MyPhoto>(`/swipe/photos/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: { album },
    auth: 'required',
    forwardClientIp: true,
  });
}

/** Pins or unpins a LIVE private-album photo as a profile highlight. */
export function highlightSwipePhoto(id: string, highlight: boolean) {
  return apiFetch<MyPhoto>(`/swipe/photos/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: { highlight },
    auth: 'required',
    forwardClientIp: true,
  });
}

/** The private album of the person I matched with. */
export async function listSwipeAlbum(matchId: string): Promise<SwipeAlbumPhoto[]> {
  return (
    await apiFetch<{ items: SwipeAlbumPhoto[] }>(
      `/swipe/matches/${encodeURIComponent(matchId)}/album`,
      { auth: 'required', forwardClientIp: true },
    )
  ).items;
}

export function deleteSwipePhoto(id: string) {
  return apiFetch<void>(`/swipe/photos/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    auth: 'required',
    forwardClientIp: true,
  });
}

export async function getSwipeDeck(): Promise<SwipeCard[]> {
  return (
    await apiFetch<{ items: SwipeCard[] }>('/swipe/deck', {
      auth: 'required',
      forwardClientIp: true,
    })
  ).items;
}

/** A person's page by username: 404 is one answer for every no, 429 once the day's names are spent. */
export function getSwipePerson(username: string) {
  return apiFetch<SwipePerson>(`/swipe/people/${encodeURIComponent(username)}`, {
    auth: 'required',
    forwardClientIp: true,
  });
}

/** Blocks the person of a photo or a match, in the three apps (an account id is never sent). */
export function blockSwipePerson(target: { photoId: string } | { matchId: string }) {
  return apiFetch<void>('/swipe/people/block', {
    method: 'POST',
    body: target,
    auth: 'required',
    forwardClientIp: true,
  });
}

export function voteSwipe(photoId: string, like: boolean, superLike = false) {
  // `recorded` is false when the vote did not count (already voted on): absent in an old API.
  return apiFetch<{ match: { id: string; nickname: string } | null; recorded?: boolean }>(
    '/swipe/votes',
    {
      method: 'POST',
      body: { photoId, like, superLike },
      auth: 'required',
      forwardClientIp: true,
    },
  );
}

/** Undoes my last vote (recent, without a match) and returns its card. */
export function undoSwipeVote() {
  return apiFetch<{ card: SwipeCard }>('/swipe/votes/undo', {
    method: 'POST',
    auth: 'required',
    forwardClientIp: true,
  });
}

/** My figures: the last 7 days and the 7 before. */
export function getSwipeStats() {
  return apiFetch<SwipeStats>('/swipe/stats', { auth: 'required', forwardClientIp: true });
}

export async function listSwipeMatches(): Promise<SwipeMatch[]> {
  return (
    await apiFetch<{ items: SwipeMatch[] }>('/swipe/matches', {
      auth: 'required',
      forwardClientIp: true,
    })
  ).items;
}

/** The messages with the cards of the shared Lives among them (`cards` is absent from an older API). */
export async function readSwipeMessages(
  matchId: string,
  after?: string,
): Promise<{ items: SwipeMessage[]; cards?: SwipeShareCard[] }> {
  const path = `/swipe/matches/${encodeURIComponent(matchId)}/messages`;
  return apiFetch<{ items: SwipeMessage[]; cards?: SwipeShareCard[] }>(path, {
    auth: 'required',
    forwardClientIp: true,
    query: { after },
  });
}

export async function listSwipeMessages(matchId: string, after?: string): Promise<SwipeMessage[]> {
  return (await readSwipeMessages(matchId, after)).items;
}

/** Shares a Live in a chat: a message of its own, with the Live's id and nothing else. */
export function shareLiveInChat(matchId: string, liveId: string) {
  return apiFetch<SwipeMessage>(`/swipe/matches/${encodeURIComponent(matchId)}/messages`, {
    method: 'POST',
    body: { liveId },
    auth: 'required',
    forwardClientIp: true,
  });
}

export function sendSwipeMessage(matchId: string, text: string) {
  return apiFetch<SwipeMessage>(`/swipe/matches/${encodeURIComponent(matchId)}/messages`, {
    method: 'POST',
    body: { text },
    auth: 'required',
    forwardClientIp: true,
  });
}

export function unmatchSwipe(matchId: string) {
  return apiFetch<void>(`/swipe/matches/${encodeURIComponent(matchId)}`, {
    method: 'DELETE',
    auth: 'required',
    forwardClientIp: true,
  });
}

export function blockSwipeMatch(matchId: string) {
  return apiFetch<void>(`/swipe/matches/${encodeURIComponent(matchId)}/block`, {
    method: 'POST',
    auth: 'required',
    forwardClientIp: true,
  });
}

export function reportSwipe(input: {
  photoId?: string;
  matchId?: string;
  availabilityId?: string;
  liveId?: string;
  /** A comment of the Live's room, reported by a moderator (with `liveId`). */
  commentId?: string;
  reason: SwipeReportReason;
  details?: string;
  block?: boolean;
}) {
  return apiFetch<void>('/swipe/reports', {
    method: 'POST',
    body: input,
    auth: 'required',
    forwardClientIp: true,
  });
}

export function requestSwipeTakedown(input: {
  email: string;
  photoRef?: string;
  reason: TakedownReason;
  details: string;
  locale: 'es' | 'en';
  website?: string;
}) {
  return apiFetch<{ id: string }>('/swipe/takedown', {
    method: 'POST',
    body: input,
    forwardClientIp: true,
  });
}

/**
 * An image from the API (a photo, or a verification photo), as the signed-in person: the route
 * handlers pass it to the browser, which never calls the API itself (BFF).
 */
export async function fetchSwipeImage(path: string): Promise<Response> {
  const token = (await cookies()).get(ACCESS_COOKIE)?.value;
  if (!token) return new Response(null, { status: 401 });
  const response = await fetch(`${env.API_URL}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok || !response.body) return new Response(null, { status: response.status });
  return new Response(response.body, {
    status: 200,
    headers: {
      'Content-Type': 'image/webp',
      'Cache-Control': path.includes('verification') ? 'private, no-store' : 'private, max-age=300',
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': 'inline',
    },
  });
}

// ---- Admin -----------------------------------------------------------------------------------------

export function getAdminSwipeOverview() {
  return apiFetch<AdminSwipeOverview>('/admin/swipe/overview', { auth: 'required' });
}

export async function listAdminSwipePhotos(status: PhotoStatus): Promise<AdminPhoto[]> {
  return (
    await apiFetch<{ items: AdminPhoto[] }>('/admin/swipe/photos', {
      auth: 'required',
      query: { status },
    })
  ).items;
}

export function approveSwipePhoto(id: string) {
  return apiFetch<void>(`/admin/swipe/photos/${encodeURIComponent(id)}/approve`, {
    method: 'POST',
    auth: 'required',
  });
}

export function rejectSwipePhoto(id: string, reason: string, block: boolean) {
  return apiFetch<void>(`/admin/swipe/photos/${encodeURIComponent(id)}/reject`, {
    method: 'POST',
    body: { reason, block },
    auth: 'required',
  });
}

export function hideSwipePhoto(id: string) {
  return apiFetch<void>(`/admin/swipe/photos/${encodeURIComponent(id)}/hide`, {
    method: 'POST',
    auth: 'required',
  });
}

export async function listAdminSwipeReports(status: AdminReport['status']): Promise<AdminReport[]> {
  return (
    await apiFetch<{ items: AdminReport[] }>('/admin/swipe/reports', {
      auth: 'required',
      query: { status },
    })
  ).items;
}

export function dismissSwipeReport(id: string) {
  return apiFetch<void>(`/admin/swipe/reports/${encodeURIComponent(id)}/dismiss`, {
    method: 'POST',
    auth: 'required',
  });
}

export function actOnSwipeReport(
  id: string,
  input: {
    removePhoto: boolean;
    removeFlash?: boolean;
    blockImage: boolean;
    suspend: SwipeSuspension | null;
  },
) {
  return apiFetch<void>(`/admin/swipe/reports/${encodeURIComponent(id)}/action`, {
    method: 'POST',
    body: input,
    auth: 'required',
  });
}

export async function listAdminSwipeTakedowns(
  status: AdminTakedown['status'],
): Promise<AdminTakedown[]> {
  return (
    await apiFetch<{ items: AdminTakedown[] }>('/admin/swipe/takedowns', {
      auth: 'required',
      query: { status },
    })
  ).items;
}

export function decideSwipeTakedown(id: string, remove: boolean, response?: string) {
  return apiFetch<void>(`/admin/swipe/takedowns/${encodeURIComponent(id)}`, {
    method: 'POST',
    body: { remove, response },
    auth: 'required',
  });
}

export async function listAdminSwipeSuspensions(): Promise<AdminSuspension[]> {
  return (
    await apiFetch<{ items: AdminSuspension[] }>('/admin/swipe/suspensions', { auth: 'required' })
  ).items;
}

export function liftSwipeSuspension(userId: string) {
  return apiFetch<void>(`/admin/swipe/users/${encodeURIComponent(userId)}/suspension`, {
    method: 'DELETE',
    auth: 'required',
  });
}
