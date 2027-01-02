import 'server-only';
import { cookies, headers as requestHeaders } from 'next/headers';
import { ACCESS_COOKIE } from '@/lib/auth/constants';
import { clientHeaders } from '@/lib/auth/refresh';
import { env } from '@/lib/env';
import {
  VIEWERS_MAX_PAGES,
  VIEWERS_PAGE_SIZE,
  type FlashAudience,
  type FlashMode,
  type FlashStatus,
  type ReactionKind,
} from '../swipe-flash';
import type { NowDuration, NowIntention } from '../swipe-now';
import { apiFetch } from './client';
import type { AdminHighlightRef, SwipeMessage, SwipeReportReason } from './swipe';

/**
 * Swipe's social features, Flash first. Shapes mirror the API's
 * Flash, notices, appeals and admin social routes. Every member call sets `forwardClientIp`: the
 * API limits per visitor, and without it every member would share the web server's address.
 */

/** One of my Flashes. `views` is how many people are in its list: null unless it is live. */
export type MyFlash = {
  id: string;
  ref: string;
  status: FlashStatus;
  viewMode: FlashMode;
  audience: FlashAudience;
  expiresAt: string;
  views: number | null;
  /** The Location sticker (read by `parseFlashPlace`); absent from an API from before it. */
  place?: unknown;
};

/**
 * A person in the list of one of my live Flashes: the name they opened it with, their first live
 * public photo (shown through the checked photo route) and their reaction. No id, no time.
 */
export type FlashViewer = {
  ref: string;
  nickname: string;
  photoId: string | null;
  reaction: ReactionKind | null;
};

/** One Flash of a person in the tray. `ageHours` is whole hours since publishing; never a time. */
export type TrayFlash = { id: string; once: boolean; seen: boolean; ageHours: number };

/** A person in the tray: no author id, the Flashes oldest first. `photoId` is the first live photo. */
export type TrayPerson = {
  nickname: string | null;
  verified: boolean;
  fromMatch: boolean;
  photoId: string | null;
  unseen: number;
  ageHours: number;
  flashes: TrayFlash[];
};

/** The viewer's own circle: their photo, their name and how many of their Flashes are live. */
export type TrayMine = { photoId: string | null; nickname: string | null; live: number };

export type FlashTrayData = { people: TrayPerson[]; mine: TrayMine };

/** What the closed viewer shows before pressing Open (writes nothing). */
export type ClosedFlash = {
  id: string;
  nickname: string | null;
  verified: boolean;
  once: boolean;
  seen: boolean;
  fromMatch: boolean;
  mine: boolean;
};

/** What `POST /swipe/flashes/:id/view` answers: a single-use file token valid for 60 s. */
export type OpenedFlash = {
  token: string;
  /** The Flash's reference, shown in the report sheet so a removal request can quote it. */
  ref: string;
  expiresIn: number;
  width: number;
  height: number;
  once: boolean;
  myReaction: ReactionKind | null;
  /** The author's description of the picture for people who cannot see it, or null. */
  altText: string | null;
  /**
   * The interactive stickers as this viewer may see them (read by `parseViewStickers`); absent from
   * an API from before them.
   */
  stickers?: unknown;
  /** The Location sticker (read by `parseFlashPlace`); absent from an API from before it. */
  place?: unknown;
};

/** A DSA moderation notice shown to the affected member (also while suspended or on old terms). */
export type SwipeNotice = {
  id: string;
  kind:
    | 'FLASH_HIDDEN'
    | 'FLASH_RESTORED'
    | 'FLASH_REMOVED'
    | 'NOW_HIDDEN'
    | 'LIVE_ENDED'
    | 'PHOTO_REMOVED'
    | 'SUSPENDED';
  flashRef: string | null;
  reason: string | null;
  ruleText: string;
  automatic: boolean;
  facts: string;
  reversedAt?: string | null;
  createdAt: string;
  appealUntil: string;
  appeal: {
    id: string;
    message: string;
    status: 'OPEN' | 'ACCEPTED' | 'REJECTED';
    answer: string | null;
    createdAt: string;
    reviewedAt: string | null;
  } | null;
};

// ---- Member: Flash ---------------------------------------------------------------------------------

/** My Flashes, newest first. Never off on the API: it answers while the feature is closed. */
export async function listMyFlashes(): Promise<MyFlash[]> {
  return (
    await apiFetch<{ items: MyFlash[] }>('/swipe/flashes/mine', {
      auth: 'required',
      forwardClientIp: true,
    })
  ).items;
}

/** The tray for the deck (`people` and `mine` of `GET /swipe/flashes`). 404 while Flash is closed. */
export async function getFlashTray(): Promise<FlashTrayData> {
  const { people, mine } = await apiFetch<FlashTrayData>('/swipe/flashes', {
    auth: 'required',
    forwardClientIp: true,
  });
  return { people, mine };
}

/** Closed viewer details (`GET /swipe/flashes/:id`). Writes nothing and makes no view entry. */
export function getClosedFlash(id: string) {
  return apiFetch<ClosedFlash>(`/swipe/flashes/${encodeURIComponent(id)}`, {
    auth: 'required',
    forwardClientIp: true,
  });
}

/** Opens a Flash (`POST /swipe/flashes/:id/view`). `ackListed: true` confirms the viewer was told. */
export function openFlash(id: string) {
  return apiFetch<OpenedFlash>(`/swipe/flashes/${encodeURIComponent(id)}/view`, {
    method: 'POST',
    body: { ackListed: true },
    auth: 'required',
    forwardClientIp: true,
  });
}

/**
 * Fetches a Flash image (viewer token or admin file) with strict no-store, no-referrer and noindex
 * headers. Separate from `fetchSwipeImage`, which allows 5-minute caching.
 */
export async function fetchFlashImage(
  path: string,
  options: { requireWebp?: boolean } = {},
): Promise<Response> {
  const baseHeaders = {
    'Cache-Control': 'no-store, private',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex',
  };
  const token = (await cookies()).get(ACCESS_COOKIE)?.value;
  if (!token) {
    return new Response(null, { status: 401, headers: baseHeaders });
  }
  const forwarded = clientHeaders(await requestHeaders());
  const response = await fetch(`${env.API_URL}${path}`, {
    headers: { Authorization: `Bearer ${token}`, ...forwarded },
    cache: 'no-store',
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok || !response.body) {
    return new Response(null, { status: response.status, headers: baseHeaders });
  }
  // The author's own file is passed on only when the API says it is a webp image.
  if (options.requireWebp && !response.headers.get('content-type')?.startsWith('image/webp')) {
    await response.body.cancel();
    return new Response(null, { status: 502, headers: baseHeaders });
  }
  return new Response(response.body, {
    status: 200,
    headers: {
      ...baseHeaders,
      'Content-Type': 'image/webp',
      'Content-Disposition': 'inline',
    },
  });
}

/** Sets or changes my reaction to a Flash I opened (`PUT /swipe/flashes/:id/reaction`). */
export function reactToFlash(id: string, kind: ReactionKind) {
  return apiFetch<void>(`/swipe/flashes/${encodeURIComponent(id)}/reaction`, {
    method: 'PUT',
    body: { kind },
    auth: 'required',
    forwardClientIp: true,
  });
}

/** Removes my reaction (`DELETE /swipe/flashes/:id/reaction`). Never off on the API. */
export function unreactToFlash(id: string) {
  return apiFetch<void>(`/swipe/flashes/${encodeURIComponent(id)}/reaction`, {
    method: 'DELETE',
    auth: 'required',
    forwardClientIp: true,
  });
}

/** Reports a Flash I opened, with optional simultaneous block. */
export function reportFlash(input: {
  flashId: string;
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

/** Blocks the author of a Flash I opened (account id is never exposed). */
export function blockFlashAuthor(flashId: string) {
  return apiFetch<void>('/swipe/people/block', {
    method: 'POST',
    body: { flashId },
    auth: 'required',
    forwardClientIp: true,
  });
}

/** Sends a reply to a match's Flash into the match's chat (`flashReply: true`). */
export function replyToFlash(matchId: string, flashId: string, text: string) {
  return apiFetch<SwipeMessage>(`/swipe/matches/${encodeURIComponent(matchId)}/messages`, {
    method: 'POST',
    body: { text, flashId },
    auth: 'required',
    forwardClientIp: true,
  });
}

export { VIEWERS_MAX_PAGES, VIEWERS_PAGE_SIZE };

type ViewersPage = { items: FlashViewer[]; total: number; totalPages: number };

/** The people of a live Flash as the page shows them: `pages` is how many pages of 100 it read. */
export type FlashViewers = { items: FlashViewer[]; total: number; pages: number };

/**
 * Who opened one of my live Flashes, by name, with their photo and reaction: the first `pages`
 * pages of `pageSize` (100 unless asked otherwise; one page unless the person asked to see more),
 * in the API's order (newest first by the first opening, then by id). Each page is its own
 * snapshot, so a person who moved between two reads is shown once.
 */
export async function listFlashViewers(
  id: string,
  pages = 1,
  pageSize = VIEWERS_PAGE_SIZE,
): Promise<FlashViewers> {
  const read = (page: number) =>
    apiFetch<ViewersPage>(`/swipe/flashes/${encodeURIComponent(id)}/viewers`, {
      auth: 'required',
      forwardClientIp: true,
      query: { page, pageSize },
    });
  const first = await read(1);
  const wanted = Math.min(Math.max(1, Math.trunc(pages)), VIEWERS_MAX_PAGES, first.totalPages);
  const rest = await Promise.all(
    Array.from({ length: Math.max(0, wanted - 1) }, (_, index) => read(index + 2)),
  );
  const seen = new Set<string>();
  const items = [first, ...rest]
    .flatMap((page) => page.items)
    .filter((viewer) => !seen.has(viewer.ref) && Boolean(seen.add(viewer.ref)));
  return { items, total: rest.at(-1)?.total ?? first.total, pages: Math.max(1, wanted) };
}

/** One page of the people of a live Flash of mine: the activity sheet reads one at a time. */
export type FlashViewersPage = { items: FlashViewer[]; total: number; totalPages: number };

/**
 * One page (`page`, `pageSize` people) of who opened one of my live Flashes. The sheet asks for the
 * first page to refresh and for the next one on "See more": never all the loaded pages again, so
 * its reads stay far from the 30 a minute the route allows (My Flashes shares them).
 */
export async function listFlashViewersPage(
  id: string,
  page: number,
  pageSize = VIEWERS_PAGE_SIZE,
): Promise<FlashViewersPage> {
  const { items, total, totalPages } = await apiFetch<ViewersPage>(
    `/swipe/flashes/${encodeURIComponent(id)}/viewers`,
    { auth: 'required', forwardClientIp: true, query: { page, pageSize } },
  );
  return { items, total, totalPages };
}

// ---- Interactive stickers: answers ------------------------------------------------------------

/** What a viewer sends for one sticker: a poll option or a slider value, or a question's text. */
export type AnswerInput = { choice: number } | { text: string };

/** The answers to one sticker of my live Flash, as the activity sheet reads them. */
export type AnswerSheetSticker = {
  id: string;
  type: 'POLL' | 'QUESTION' | 'SLIDER';
  prompt: string;
  /** A poll's two options, by their words (absent from an API from before they were sent). */
  options?: [string, string];
  /** A slider's emoji (absent from an older API). */
  emoji?: string;
  tally: { options: [number, number] } | { average: number; count: number } | { count: number };
  items: { ref: string; nickname: string; choice?: number; text?: string }[];
  page: number;
  totalPages: number;
};

/** Answers one sticker of a Flash I opened, once: 200 with my answer and, if shown, the results. */
export function putFlashAnswer(flashId: string, stickerId: string, input: AnswerInput) {
  return apiFetch<{ myAnswer: unknown; results: unknown }>(
    `/swipe/flashes/${encodeURIComponent(flashId)}/answers/${encodeURIComponent(stickerId)}`,
    { method: 'PUT', body: input, auth: 'required', forwardClientIp: true },
  );
}

/** Withdraws my answer to a question: 204 always. */
export function deleteFlashAnswer(flashId: string, stickerId: string) {
  return apiFetch<void>(
    `/swipe/flashes/${encodeURIComponent(flashId)}/answers/${encodeURIComponent(stickerId)}`,
    { method: 'DELETE', auth: 'required', forwardClientIp: true },
  );
}

/** The answers to my own live Flash, one page of people for every sticker. */
export async function listFlashAnswers(flashId: string, page: number) {
  return (
    await apiFetch<{ stickers: AnswerSheetSticker[] }>(
      `/swipe/flashes/${encodeURIComponent(flashId)}/answers`,
      { auth: 'required', forwardClientIp: true, query: { page } },
    )
  ).stickers;
}

/** Reports one answer to a question of my Flash (`ref` from the list), optionally blocking. */
export function reportFlashAnswer(
  flashId: string,
  ref: string,
  body: { reason: SwipeReportReason; details?: string; block?: boolean },
) {
  return apiFetch<void>(
    `/swipe/flashes/${encodeURIComponent(flashId)}/answers/${encodeURIComponent(ref)}/report`,
    { method: 'POST', body, auth: 'required', forwardClientIp: true },
  );
}

/** Ends a Flash of mine, in any state: 204. Never off on the API. */
export function deleteFlash(id: string) {
  return apiFetch<void>(`/swipe/flashes/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    auth: 'required',
    forwardClientIp: true,
  });
}

/** Blocks a person of the list of my Flash, in the three apps (their account id is never sent). */
export function blockFlashViewer(flashId: string, viewerRef: string) {
  return apiFetch<void>('/swipe/people/block', {
    method: 'POST',
    body: { flashId, viewerRef },
    auth: 'required',
    forwardClientIp: true,
  });
}

// ---- Member: Notices & Appeals ----------------------------------------------------------------

/** My DSA moderation notices, newest first. Works while suspended or on old terms; 404 without profile. */
export async function listMyNotices(): Promise<SwipeNotice[]> {
  return (
    await apiFetch<{ items: SwipeNotice[] }>('/swipe/notices', {
      auth: 'required',
      forwardClientIp: true,
    })
  ).items;
}

/** Submits an appeal against one of my moderation notices (within 6 months). */
export function submitSwipeAppeal(noticeId: string, message: string) {
  return apiFetch<{ id: string }>('/swipe/appeals', {
    method: 'POST',
    body: { noticeId, message },
    auth: 'required',
    forwardClientIp: true,
  });
}

// ---- Admin: Flashes, Appeals, Held Cases, Health and Stats ---------------------------------

export type AdminSocialHealth = {
  overdueFiles: number;
  oldestOverdueSeconds: number | null;
  hiddenFlashes: number;
  overdueHiddenFlashes: number;
  oldestHiddenAt: string | null;
  heldFlashes: number;
  oldestHeldAt: string | null;
  openAppeals: number;
  openHeldCases: number;
  openSeriousReports: number;
};

export type AdminSocialStatRow = {
  day: string;
  key: string;
  count: number;
};

/**
 * A sticker as the team reads it: the texts only. A mention carries the nickname and never an
 * account id; a held case's list never has a mention.
 */
export type AdminSticker =
  | { id: string; type: 'POLL'; prompt: string; options: [string, string] }
  | { id: string; type: 'QUESTION'; prompt: string }
  | { id: string; type: 'SLIDER'; prompt: string; emoji: string }
  | { id: string; type: 'MENTION'; nickname: string | null };

/** The place of a Flash as the team reads it: a label has no kind. */
export type AdminPlace = { name: string; kind: string | null };

export type AdminFlash = {
  id: string;
  ref: string;
  status: string;
  hiddenCause: string | null;
  viewMode: FlashMode;
  audience: FlashAudience;
  createdAt: string;
  expiresAt: string;
  endedAt: string | null;
  reviewedAt: string | null;
  restoredAt: string | null;
  fileKeepUntil: string | null;
  preserve: boolean;
  preserveNote: string | null;
  hasFile: boolean;
  /** Kept in its author's archive. */
  archived?: boolean;
  /** The Destacados it is in; empty or absent when none (absent from an old API). */
  highlights?: AdminHighlightRef[];
  openReports: number;
  openTakedowns: number;
  targetAt: string | null;
  overdue: boolean;
  daysLeft: number | null;
  /** The stickers' texts; empty when it has none, or after the Flash ended (absent from an old API). */
  stickers?: AdminSticker[];
  place?: AdminPlace | null;
  altText?: string | null;
  owner: {
    id: string;
    name: string;
    email: string;
    nickname: string | null;
    suspended: boolean;
    hasVerificationPhoto: boolean;
  };
};

export type AdminAppeal = {
  id: string;
  message: string;
  status: 'OPEN' | 'ACCEPTED' | 'REJECTED';
  answer: string | null;
  createdAt: string;
  reviewedAt: string | null;
  user: { id: string; name: string; email: string; nickname: string | null };
  notice: {
    id: string;
    kind: SwipeNotice['kind'];
    flashRef: string | null;
    reason: string | null;
    ruleText: string;
    automatic: boolean;
    facts: string;
    createdAt: string;
  };
};

export type AdminHeldCase = {
  id: string;
  kind: string;
  flashRef: string | null;
  category: string;
  authorNickname: string | null;
  /** The texts and emoji of the detached Flash's stickers; never a mention (absent from an old API). */
  stickers?: AdminSticker[];
  hasFile: boolean;
  fileKeepUntil: string | null;
  preserve: boolean;
  preserveNote: string | null;
  openedAt: string;
  decidedAt: string | null;
  decision: string | null;
};

export function getAdminSocialHealth() {
  return apiFetch<AdminSocialHealth>('/admin/swipe/social/health', { auth: 'required' });
}

export async function listAdminSocialStats(): Promise<AdminSocialStatRow[]> {
  return (
    await apiFetch<{ items: AdminSocialStatRow[] }>('/admin/swipe/social/stats', {
      auth: 'required',
    })
  ).items;
}

export async function listAdminFlashes(status: 'new' | 'hidden' | 'held'): Promise<AdminFlash[]> {
  return (
    await apiFetch<{ items: AdminFlash[] }>('/admin/swipe/flashes', {
      auth: 'required',
      query: { status },
    })
  ).items;
}

export function hideAdminHighlight(id: string) {
  return apiFetch<void>(`/admin/swipe/highlights/${encodeURIComponent(id)}/hide`, {
    method: 'POST',
    auth: 'required',
  });
}

export function unhideAdminHighlight(id: string) {
  return apiFetch<void>(`/admin/swipe/highlights/${encodeURIComponent(id)}/unhide`, {
    method: 'POST',
    auth: 'required',
  });
}

export function reviewAdminFlash(id: string) {
  return apiFetch<void>(`/admin/swipe/flashes/${encodeURIComponent(id)}/reviewed`, {
    method: 'POST',
    auth: 'required',
  });
}

export function hideAdminFlash(id: string) {
  return apiFetch<void>(`/admin/swipe/flashes/${encodeURIComponent(id)}/hide`, {
    method: 'POST',
    auth: 'required',
  });
}

export function restoreAdminFlash(id: string) {
  return apiFetch<void>(`/admin/swipe/flashes/${encodeURIComponent(id)}/restore`, {
    method: 'POST',
    auth: 'required',
  });
}

export function removeAdminFlash(
  id: string,
  input: { reason: string; blockImage?: boolean; category?: SwipeReportReason },
) {
  return apiFetch<void>(`/admin/swipe/flashes/${encodeURIComponent(id)}/remove`, {
    method: 'POST',
    body: input,
    auth: 'required',
  });
}

export function releaseAdminFlash(id: string) {
  return apiFetch<void>(`/admin/swipe/flashes/${encodeURIComponent(id)}/release`, {
    method: 'POST',
    auth: 'required',
  });
}

export function preserveAdminFlash(id: string, input: { on: boolean; note?: string }) {
  return apiFetch<void>(`/admin/swipe/flashes/${encodeURIComponent(id)}/preserve`, {
    method: 'POST',
    body: input,
    auth: 'required',
  });
}

export function confirmAdminReport(id: string) {
  return apiFetch<void>(`/admin/swipe/reports/${encodeURIComponent(id)}/confirm`, {
    method: 'POST',
    auth: 'required',
  });
}

export function markAdminReportAuthorities(id: string) {
  return apiFetch<void>(`/admin/swipe/reports/${encodeURIComponent(id)}/authorities`, {
    method: 'POST',
    auth: 'required',
  });
}

export function openAdminTakedownCase(id: string) {
  return apiFetch<{ reportId: string }>(
    `/admin/swipe/takedowns/${encodeURIComponent(id)}/open-case`,
    {
      method: 'POST',
      auth: 'required',
    },
  );
}

export async function listAdminAppeals(
  status: 'OPEN' | 'ACCEPTED' | 'REJECTED',
): Promise<AdminAppeal[]> {
  return (
    await apiFetch<{ items: AdminAppeal[] }>('/admin/swipe/appeals', {
      auth: 'required',
      query: { status },
    })
  ).items;
}

export function acceptAdminAppeal(id: string, answer: string) {
  return apiFetch<void>(`/admin/swipe/appeals/${encodeURIComponent(id)}/accept`, {
    method: 'POST',
    body: { answer },
    auth: 'required',
  });
}

export function rejectAdminAppeal(id: string, answer: string) {
  return apiFetch<void>(`/admin/swipe/appeals/${encodeURIComponent(id)}/reject`, {
    method: 'POST',
    body: { answer },
    auth: 'required',
  });
}

export async function listAdminHeldCases(): Promise<AdminHeldCase[]> {
  return (
    await apiFetch<{ items: AdminHeldCase[] }>('/admin/swipe/held-cases', { auth: 'required' })
  ).items;
}

export function decideAdminHeldCase(
  id: string,
  input: { decision: 'NO_ACTION' | 'REMOVE'; blockImage?: boolean },
) {
  return apiFetch<void>(`/admin/swipe/held-cases/${encodeURIComponent(id)}/decide`, {
    method: 'POST',
    body: input,
    auth: 'required',
  });
}

export function preserveAdminHeldCase(id: string, input: { on: boolean; note?: string }) {
  return apiFetch<void>(`/admin/swipe/held-cases/${encodeURIComponent(id)}/preserve`, {
    method: 'POST',
    body: input,
    auth: 'required',
  });
}

// ---- Member: Now -----------------------------------------------------------------------------------

export type NowCity = { id: string; name: string; countryCode: string };

export type MyNow = {
  id: string;
  cityId: string;
  intention: NowIntention;
  line: string | null;
  expiresAt: string;
};

export type NowCard = {
  id: string;
  nickname: string;
  verified: boolean;
  gender: string | null;
  intention: NowIntention;
  line: string | null;
  photoId: string;
};

export type NowList = {
  mine: MyNow | null;
  waiting: boolean;
  items: NowCard[];
};

export type NowInterestResult = {
  match: { id: string; nickname: string } | null;
};

export async function listNowCities(): Promise<NowCity[]> {
  return (
    await apiFetch<{ items: NowCity[] }>('/swipe/now/cities', {
      auth: 'required',
      forwardClientIp: true,
    })
  ).items;
}

export function getNowList(): Promise<NowList> {
  return apiFetch<NowList>('/swipe/now', {
    auth: 'required',
    forwardClientIp: true,
  });
}

export function startNow(input: {
  cityId: string;
  intention: NowIntention;
  line?: string;
  minutes: NowDuration;
}): Promise<MyNow> {
  return apiFetch<MyNow>('/swipe/now', {
    method: 'PUT',
    body: input,
    auth: 'required',
    forwardClientIp: true,
  });
}

/** Stops my Now availability. Never off on the API. */
export function stopNow(): Promise<void> {
  return apiFetch<void>('/swipe/now', {
    method: 'DELETE',
    auth: 'required',
    forwardClientIp: true,
  });
}

export function sendNowInterest(id: string, interested: boolean): Promise<NowInterestResult> {
  return apiFetch<NowInterestResult>(`/swipe/now/${encodeURIComponent(id)}/interest`, {
    method: 'POST',
    body: { interested },
    auth: 'required',
    forwardClientIp: true,
  });
}

// ---- Admin: Now live moderation & cities -----------------------------------------------------------

export type AdminNowItem = {
  id: string;
  userId: string;
  nickname: string;
  cityId: string;
  cityName: string;
  countryCode: string;
  intention: NowIntention;
  line: string | null;
  startedAt: string;
  expiresAt: string;
  reviewedAt: string | null;
};

export type AdminNowCity = {
  id: string;
  countryCode: string;
  name: string;
  createdAt: string;
};

export async function listAdminNow(): Promise<AdminNowItem[]> {
  return (await apiFetch<{ items: AdminNowItem[] }>('/admin/swipe/now', { auth: 'required' }))
    .items;
}

export function markAdminNowReviewed(id: string) {
  return apiFetch<void>(`/admin/swipe/now/${encodeURIComponent(id)}/reviewed`, {
    method: 'POST',
    auth: 'required',
  });
}

export function endAdminNow(id: string, reason?: string) {
  return apiFetch<void>(`/admin/swipe/now/${encodeURIComponent(id)}/end`, {
    method: 'POST',
    body: reason ? { reason } : {},
    auth: 'required',
  });
}

export async function listAdminNowCities(): Promise<AdminNowCity[]> {
  return (
    await apiFetch<{ items: AdminNowCity[] }>('/admin/swipe/social/cities', { auth: 'required' })
  ).items;
}

export function addAdminNowCity(input: { countryCode: string; name: string }) {
  return apiFetch<AdminNowCity>('/admin/swipe/social/cities', {
    method: 'POST',
    body: input,
    auth: 'required',
  });
}

// ---- Member: Live broadcasts -----------------------------------------------------------------------

export type LiveCard = {
  id: string;
  title: string;
  audience: FlashAudience;
  viewerCount: number;
  startedAt: string;
  fromMatch: boolean;
  mine: boolean;
  /** The API can share this Live in a chat (absent from an API from before it: no "Share"). */
  share?: boolean;
  /** A practice: only the host is in the room, and nobody else can see it. */
  practice?: boolean;
  /** The host's own card only: this Live is being recorded to their private archive. */
  record?: boolean;
  /** The host's own card only: the recorder has started on the media server. */
  recording?: boolean;
  host: {
    nickname: string;
    verified: boolean;
    photoId: string | null;
  };
};

export type LiveTicket = {
  ticket: string;
  expiresIn: number;
  role: 'host' | 'viewer';
  /** The media room and a token for it. Only a Live started before Lives moved to the SFU has none. */
  livekit?: { url: string; token: string };
};

/** What this API can do for the person: no `practice` from an API from before it. */
export type LiveCan = { practice?: boolean; schedule?: boolean; record?: boolean };

export async function getLiveListing(): Promise<{ items: LiveCard[]; can: LiveCan }> {
  const answer = await apiFetch<{ items: LiveCard[]; can?: LiveCan }>('/swipe/live', {
    auth: 'required',
    forwardClientIp: true,
  });
  return { items: answer.items, can: answer.can ?? {} };
}

export async function listLiveStreams(): Promise<LiveCard[]> {
  return (await getLiveListing()).items;
}

export function getLiveStream(id: string): Promise<LiveCard> {
  return apiFetch<LiveCard>(`/swipe/live/${encodeURIComponent(id)}`, {
    auth: 'required',
    forwardClientIp: true,
  });
}

export function startLiveStream(
  input: {
    /** Missing: a Live with no title (an API from before this answers 400). */
    title?: string;
    audience: FlashAudience;
    /** Sent only when the page showed the sentence that says the Live is recorded. */
    record?: boolean;
  } & ({ consent: true; ackScreenshots: true } | { practice: true }),
): Promise<LiveCard> {
  return apiFetch<LiveCard>('/swipe/live', {
    method: 'POST',
    body: { ...input, sfu: true },
    auth: 'required',
    forwardClientIp: true,
  });
}

/**
 * `stage`: the page is a guest on camera and is recovering its media or its chat, so the turn goes
 * on. Any other ticket of a guest ends the turn, so only that page says it; no body is a page of
 * before.
 */
export function issueLiveTicket(id: string, stage = false): Promise<LiveTicket> {
  return apiFetch<LiveTicket>(`/swipe/live/${encodeURIComponent(id)}/ticket`, {
    method: 'POST',
    ...(stage ? { body: { stage: true } } : {}),
    auth: 'required',
    forwardClientIp: true,
  });
}

/**
 * A practice becomes the Live: pressing the button is the declaration, as at a plain start. The
 * answer is the card without `practice`, also when the Live was already on air.
 */
export function goLiveStream(id: string, record = false): Promise<LiveCard> {
  return apiFetch<LiveCard>(`/swipe/live/${encodeURIComponent(id)}/go`, {
    method: 'POST',
    body: { consent: true, ackScreenshots: true, record },
    auth: 'required',
    forwardClientIp: true,
  });
}

/** Ends the host's own Live stream. Never off on the API. */
export function endLiveStream(id: string): Promise<void> {
  return apiFetch<void>(`/swipe/live/${encodeURIComponent(id)}/end`, {
    method: 'POST',
    auth: 'required',
    forwardClientIp: true,
  });
}

/** What a host reads when their Live has ended: the length in seconds and five counts. */
export type LiveSummary = {
  duration: number;
  watchers: number;
  peakViewers: number;
  hearts: number;
  comments: number;
  newMatches: number;
};

/** The summary of the host's own ended Live. 404 for anybody else and for one that has none. */
export function getLiveSummary(id: string): Promise<LiveSummary> {
  return apiFetch<LiveSummary>(`/swipe/live/${encodeURIComponent(id)}/summary`, {
    auth: 'required',
  });
}

// ---- Scheduled Lives --------------------------------------------------------------------------

/** A host's own scheduled Live: a title (maybe empty) and an instant. */
export type LiveSchedule = { id: string; title: string; startsAt: string };

/** What another person's "Coming up" card says: their next one, and whether the caller asked. */
export type LiveScheduleCard = LiveSchedule & {
  host: { nickname: string; verified: boolean; photoId: string | null };
  reminded: boolean;
};

/** A page of any of the lists: `next` is the cursor of the following one, or null. */
export type SchedulePage<T> = { items: T[]; next: string | null };

const SCHEDULES = '/swipe/live-schedules';
const after = (cursor?: string | null) => (cursor ? `?after=${encodeURIComponent(cursor)}` : '');

export function createLiveSchedule(input: {
  title?: string;
  startsAt: string;
}): Promise<LiveSchedule> {
  return apiFetch<LiveSchedule>(SCHEDULES, {
    method: 'POST',
    body: input,
    auth: 'required',
    forwardClientIp: true,
  });
}

export function listMyLiveSchedules(cursor?: string | null): Promise<SchedulePage<LiveSchedule>> {
  return apiFetch<SchedulePage<LiveSchedule>>(`${SCHEDULES}/mine${after(cursor)}`, {
    auth: 'required',
  });
}

export function updateLiveSchedule(
  id: string,
  input: { title?: string; startsAt?: string },
): Promise<LiveSchedule> {
  return apiFetch<LiveSchedule>(`${SCHEDULES}/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: input,
    auth: 'required',
    forwardClientIp: true,
  });
}

export function deleteLiveSchedule(id: string): Promise<void> {
  return apiFetch<void>(`${SCHEDULES}/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    auth: 'required',
  });
}

export function listLiveScheduleCards(
  cursor?: string | null,
): Promise<SchedulePage<LiveScheduleCard>> {
  return apiFetch<SchedulePage<LiveScheduleCard>>(`${SCHEDULES}${after(cursor)}`, {
    auth: 'required',
    forwardClientIp: true,
  });
}

export function setLiveReminder(id: string, on: boolean): Promise<void> {
  return apiFetch<void>(`${SCHEDULES}/${encodeURIComponent(id)}/reminder`, {
    method: on ? 'PUT' : 'DELETE',
    auth: 'required',
  });
}

// ---- Admin: Live moderation ------------------------------------------------------------------------

export type AdminLiveItem = {
  id: string;
  title: string;
  audience: FlashAudience;
  viewerCount: number;
  peakViewers: number;
  startedAt: string;
  reviewedAt: string | null;
  /** Until when a serious report does not end the Live at once. */
  reviewHoldsUntil: string | null;
  host: {
    id: string;
    nickname: string;
    email: string;
  };
};

export async function listAdminLives(): Promise<AdminLiveItem[]> {
  return (await apiFetch<{ items: AdminLiveItem[] }>('/admin/swipe/live', { auth: 'required' }))
    .items;
}

/** An upcoming schedule in the team's Lives screen: nothing says who asked to be reminded. */
export type AdminLiveSchedule = {
  id: string;
  title: string;
  startsAt: string;
  host: { id: string; nickname: string; email: string };
};

/** A page of them, soonest first; `next` is the cursor of the page after it, or null. */
export function listAdminLiveSchedules(after?: string): Promise<SchedulePage<AdminLiveSchedule>> {
  const query = after ? `?after=${encodeURIComponent(after)}` : '';
  return apiFetch<SchedulePage<AdminLiveSchedule>>(`/admin/swipe/live-schedules${query}`, {
    auth: 'required',
  });
}

export function deleteAdminLiveSchedule(id: string) {
  return apiFetch<void>(`/admin/swipe/live-schedules/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    auth: 'required',
  });
}

export function markAdminLiveReviewed(id: string) {
  return apiFetch<void>(`/admin/swipe/live/${encodeURIComponent(id)}/reviewed`, {
    method: 'POST',
    auth: 'required',
  });
}

export function endAdminLive(id: string, reason?: string) {
  return apiFetch<void>(`/admin/swipe/live/${encodeURIComponent(id)}/end`, {
    method: 'POST',
    body: reason ? { reason } : {},
    auth: 'required',
  });
}
