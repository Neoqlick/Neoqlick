'use server';

import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { cruisingLocaleOrDefault } from '@/i18n/locale';
import { ApiError, isApiError } from '@/lib/api/errors';
import {
  listSwipeMatches,
  reportSwipe,
  shareLiveInChat,
  SWIPE_REPORT_REASONS,
  type SwipeReportReason,
} from '@/lib/api/swipe';
import {
  createLiveSchedule,
  deleteLiveSchedule,
  endLiveStream,
  getLiveStream,
  getLiveSummary,
  goLiveStream,
  issueLiveTicket,
  listLiveScheduleCards,
  listLiveStreams,
  listMyLiveSchedules,
  setLiveReminder,
  startLiveStream,
  updateLiveSchedule,
  type LiveCard,
  type LiveSchedule,
  type LiveScheduleCard,
  type LiveSummary,
  type LiveTicket,
  type SchedulePage,
} from '@/lib/api/swipe-social';
import { z } from 'zod';
import { parseLiveSummary } from '@/lib/live-summary';
import { LIVE_TITLE_MAX } from '@/lib/swipe-live';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What a Server Action is sent can be anything: the shape is checked before it is used. */
const startInputSchema = z.object({
  /** Optional: a Live with no title is a Live with none. */
  title: z.string().optional(),
  /** The host's nickname, for an API that still asks for a title. */
  fallbackTitle: z.string().optional(),
  /** A practice: the room is the host's alone and nobody sees it. */
  practice: z.boolean().optional(),
  /** Only when the page was showing the sentence that says the Live is recorded; missing is no. */
  record: z.boolean().optional(),
});

const cleanTitle = (value: string) => value.replace(/[\r\n]+/g, ' ').trim();
const reportInputSchema = z.object({
  liveId: z.string(),
  commentId: z.string().optional(),
  reason: z.string(),
  details: z.string().optional(),
  block: z.boolean().optional(),
});

export async function refreshLivesAction(): Promise<
  { ok: true; items: LiveCard[] } | { ok: false }
> {
  try {
    return { ok: true, items: await listLiveStreams() };
  } catch {
    return { ok: false };
  }
}

/**
 * A page left open while the rules changed: the API refuses everything until they are accepted (409
 * TERMS_NOT_ACCEPTED), which is not "you already have a Live".
 */
const rulesChanged = (error: ApiError) =>
  error.status === 409 && error.code === 'TERMS_NOT_ACCEPTED';

async function rulesChangedMessage(
  locale: ReturnType<typeof cruisingLocaleOrDefault>,
): Promise<string> {
  return (await getTranslations({ locale, namespace: 'Swipe.onboarding' }))('rulesChanged');
}

export type StartLiveResult =
  | { ok: true; stream: LiveCard; ticket: LiveTicket }
  | { ok: false; message: string; error?: 'invalid' };

export async function startLiveAction(
  rawLocale: string,
  rawInput: unknown,
): Promise<StartLiveResult> {
  const locale = cruisingLocaleOrDefault(rawLocale);
  const t = await getTranslations({ locale, namespace: 'Swipe.live.errors' });

  const parsed = startInputSchema.safeParse(rawInput);
  if (!parsed.success) return { ok: false, error: 'invalid', message: t('generic') };
  const input = parsed.data;

  const title = cleanTitle(input.title ?? '');
  if (title.length > LIVE_TITLE_MAX) {
    return { ok: false, message: t('titleTooLong', { max: LIVE_TITLE_MAX }) };
  }

  // A practice declares nothing: nobody sees it. Going live from it is what declares.
  const body = input.practice
    ? ({ audience: 'DECK', practice: true } as const)
    : ({
        audience: 'DECK',
        // Declared by pressing start, under the sentence that says so.
        consent: true,
        ackScreenshots: true,
        record: input.record === true,
      } as const);
  try {
    let stream: LiveCard;
    try {
      stream = await startLiveStream({ ...(title ? { title } : {}), ...body });
    } catch (error) {
      // An API from before the title became optional answers 400 for the missing one: once more,
      // with the host's nickname, so that starting is still one tap.
      const fallback = cleanTitle(input.fallbackTitle ?? '').slice(0, LIVE_TITLE_MAX);
      const missingTitle =
        isApiError(error) && error.status === 400 && error.errors.some((e) => e.path === 'title');
      if (input.practice || title || !fallback || !missingTitle) throw error;
      stream = await startLiveStream({ title: fallback, ...body });
    }
    const ticket = await issueLiveTicket(stream.id);
    revalidatePath(`/${locale}/swipe/live`);
    return { ok: true, stream, ticket };
  } catch (error) {
    if (isApiError(error)) {
      if (error.status === 400) return { ok: false, message: t('titleForbidden') };
      if (error.status === 403) return { ok: false, message: t('cannotStart') };
      if (rulesChanged(error)) return { ok: false, message: await rulesChangedMessage(locale) };
      if (error.status === 409) return { ok: false, message: t('alreadyLive') };
      if (error.status === 429) return { ok: false, message: t('tooMany') };
      if (error.status === 503) {
        return { ok: false, message: t(error.code === 'LIVE_CAPACITY' ? 'busy' : 'unavailable') };
      }
    }
    return { ok: false, message: t('generic') };
  }
}

export type GoLiveResult =
  { ok: true; stream: LiveCard } | { ok: false; message: string; gone?: boolean };

/**
 * "Go live" in a practice. The API answers 404 to everything that is not the host's own practice or
 * Live, and with the start's own codes to what the start refuses.
 */
export async function goLiveAction(
  rawLocale: string,
  streamId: unknown,
  record?: unknown,
): Promise<GoLiveResult> {
  const locale = cruisingLocaleOrDefault(rawLocale);
  const t = await getTranslations({ locale, namespace: 'Swipe.live.errors' });
  if (typeof streamId !== 'string' || !UUID.test(streamId)) {
    return { ok: false, message: t('generic'), gone: true };
  }
  try {
    const stream = await goLiveStream(streamId, record === true);
    revalidatePath(`/${locale}/swipe/live`);
    return { ok: true, stream };
  } catch (error) {
    if (isApiError(error)) {
      if (error.status === 404) return { ok: false, message: t('generic'), gone: true };
      if (error.status === 403) return { ok: false, message: t('cannotStart') };
      if (rulesChanged(error)) return { ok: false, message: await rulesChangedMessage(locale) };
      if (error.status === 409) return { ok: false, message: t('alreadyLive') };
      if (error.status === 429) return { ok: false, message: t('tooMany') };
      if (error.status === 503) {
        return { ok: false, message: t(error.code === 'LIVE_CAPACITY' ? 'busy' : 'unavailable') };
      }
    }
    return { ok: false, message: t('generic') };
  }
}

/**
 * The host's own card, for a page whose "Go live" got no answer: it says whether the room is still a
 * practice (`practice: true`), is the Live already, or is gone.
 */
export async function liveCardAction(
  streamId: unknown,
): Promise<{ ok: true; stream: LiveCard } | { ok: false; gone: boolean }> {
  if (typeof streamId !== 'string' || !UUID.test(streamId)) return { ok: false, gone: true };
  try {
    return { ok: true, stream: await getLiveStream(streamId) };
  } catch (error) {
    return { ok: false, gone: isApiError(error) && error.status === 404 };
  }
}

// ---- Scheduled Lives. A server action rejects when the network drops: each caller catches. -----

const scheduleInputSchema = z.object({
  title: z.string().optional(),
  startsAt: z.string().refine((value) => !Number.isNaN(Date.parse(value))),
});

const scheduleChangeSchema = z.object({
  title: z.string().optional(),
  startsAt: z
    .string()
    .refine((value) => !Number.isNaN(Date.parse(value)))
    .optional(),
});

export type ScheduleResult =
  | { ok: true; item: LiveSchedule }
  | { ok: false; message: string; field?: 'title' | 'startsAt'; gone?: boolean };

async function scheduleFailure(rawLocale: string, error: unknown): Promise<ScheduleResult> {
  const locale = cruisingLocaleOrDefault(rawLocale);
  const t = await getTranslations({ locale, namespace: 'Swipe.live' });
  if (isApiError(error)) {
    if (error.status === 400) {
      if (error.errors.some((e) => e.path === 'startsAt')) {
        return { ok: false, field: 'startsAt', message: t('schedule.timeRange') };
      }
      return { ok: false, field: 'title', message: t('errors.titleForbidden') };
    }
    if (rulesChanged(error)) return { ok: false, message: await rulesChangedMessage(locale) };
    if (error.status === 404) return { ok: false, gone: true, message: t('schedule.gone') };
    if (error.status === 403) return { ok: false, message: t('errors.cannotStart') };
    if (error.status === 429) return { ok: false, message: t('errors.tooMany') };
    if (error.status === 503) return { ok: false, message: t('errors.unavailable') };
  }
  return { ok: false, message: t('errors.generic') };
}

/** Schedules a Live: a title (the start's own rules) and an instant. */
export async function createScheduleAction(
  rawLocale: string,
  rawInput: unknown,
): Promise<ScheduleResult> {
  const parsed = scheduleInputSchema.safeParse(rawInput);
  if (!parsed.success)
    return scheduleFailure(
      rawLocale,
      new ApiError(400, { errors: [{ path: 'startsAt', message: '' }] }),
    );
  const title = cleanTitle(parsed.data.title ?? '');
  if (title.length > LIVE_TITLE_MAX) return scheduleFailure(rawLocale, new ApiError(400, {}));
  try {
    const item = await createLiveSchedule({
      ...(title ? { title } : {}),
      startsAt: new Date(parsed.data.startsAt).toISOString(),
    });
    return { ok: true, item };
  } catch (error) {
    return scheduleFailure(rawLocale, error);
  }
}

/** Changes the title or the time of one of the host's own: the reminders stay. */
export async function updateScheduleAction(
  rawLocale: string,
  id: unknown,
  rawInput: unknown,
): Promise<ScheduleResult> {
  if (typeof id !== 'string' || !UUID.test(id))
    return scheduleFailure(rawLocale, new ApiError(404, {}));
  const parsed = scheduleChangeSchema.safeParse(rawInput);
  if (!parsed.success) {
    return scheduleFailure(
      rawLocale,
      new ApiError(400, { errors: [{ path: 'startsAt', message: '' }] }),
    );
  }
  const title = cleanTitle(parsed.data.title ?? '');
  if (title.length > LIVE_TITLE_MAX) return scheduleFailure(rawLocale, new ApiError(400, {}));
  try {
    // The time goes only when the host changed it: a title alone is saved at any moment.
    const item = await updateLiveSchedule(id, {
      title,
      ...(parsed.data.startsAt ? { startsAt: new Date(parsed.data.startsAt).toISOString() } : {}),
    });
    return { ok: true, item };
  } catch (error) {
    return scheduleFailure(rawLocale, error);
  }
}

/** Cancels one of the host's own. The API answers 204 also when it is gone. */
export async function deleteScheduleAction(id: unknown): Promise<{ ok: boolean }> {
  if (typeof id !== 'string' || !UUID.test(id)) return { ok: false };
  try {
    await deleteLiveSchedule(id);
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

const CURSOR = /^[\w.:+-]{1,200}$/;

/** A page of the host's own, soonest first. */
export async function mySchedulesAction(
  after?: unknown,
): Promise<({ ok: true } & SchedulePage<LiveSchedule>) | { ok: false }> {
  if (after !== undefined && after !== null && (typeof after !== 'string' || !CURSOR.test(after))) {
    return { ok: false };
  }
  try {
    return { ok: true, ...(await listMyLiveSchedules(after as string | null | undefined)) };
  } catch {
    return { ok: false };
  }
}

/** A page of "Coming up". */
export async function scheduleCardsAction(
  after?: unknown,
): Promise<({ ok: true } & SchedulePage<LiveScheduleCard>) | { ok: false }> {
  if (after !== undefined && after !== null && (typeof after !== 'string' || !CURSOR.test(after))) {
    return { ok: false };
  }
  try {
    return { ok: true, ...(await listLiveScheduleCards(after as string | null | undefined)) };
  } catch {
    return { ok: false };
  }
}

/** Asks for the reminder of a card, or takes it back. 404: the card is gone, or not for the caller. */
export async function reminderAction(
  id: unknown,
  on: unknown,
): Promise<{ ok: true } | { ok: false; gone: boolean }> {
  if (typeof id !== 'string' || !UUID.test(id) || typeof on !== 'boolean') {
    return { ok: false, gone: false };
  }
  try {
    await setLiveReminder(id, on);
    return { ok: true };
  } catch (error) {
    return { ok: false, gone: isApiError(error) && error.status === 404 };
  }
}

export type LiveTicketResult =
  | { ok: true; ticket: LiveTicket }
  | { ok: false; reason: 'gone' | 'kicked' | 'error' | 'busy' | 'unavailable' };

export async function liveTicketAction(
  streamId: unknown,
  stage?: unknown,
): Promise<LiveTicketResult> {
  if (typeof streamId !== 'string' || !UUID.test(streamId)) return { ok: false, reason: 'gone' };
  try {
    // Only a page that is on camera says so; anything else (or no flag at all) is a plain ticket.
    return { ok: true, ticket: await issueLiveTicket(streamId, stage === true) };
  } catch (error) {
    if (isApiError(error)) {
      if (error.status === 404) return { ok: false, reason: 'gone' };
      if (error.status === 403) return { ok: false, reason: 'kicked' };
      if (error.status === 503 && error.code === 'LIVE_CAPACITY') {
        return { ok: false, reason: 'busy' };
      }
      if (error.status === 503 && error.code === 'LIVE_UNAVAILABLE') {
        return { ok: false, reason: 'unavailable' };
      }
    }
    return { ok: false, reason: 'error' };
  }
}

export async function endLiveAction(
  rawLocale: string,
  streamId: unknown,
): Promise<{ ok: boolean; error?: 'invalid' }> {
  const locale = cruisingLocaleOrDefault(rawLocale);
  if (typeof streamId !== 'string' || !UUID.test(streamId)) {
    return { ok: false, error: 'invalid' };
  }
  try {
    await endLiveStream(streamId);
  } catch {
    return { ok: false };
  }
  revalidatePath(`/${locale}/swipe/live`);
  return { ok: true };
}

/**
 * The summary of the host's own Live that has just ended. Anything but a well-formed answer (a 404
 * because the API has not finished ending, an API from before, a failure) is `ok: false`: the
 * page keeps the ordinary ended page.
 */
export async function liveSummaryAction(
  streamId: unknown,
): Promise<{ ok: true; summary: LiveSummary } | { ok: false }> {
  if (typeof streamId !== 'string' || !UUID.test(streamId)) return { ok: false };
  try {
    const summary = parseLiveSummary(await getLiveSummary(streamId));
    return summary ? { ok: true, summary } : { ok: false };
  } catch {
    return { ok: false };
  }
}

export async function reportLiveAction(
  rawLocale: string,
  rawInput: unknown,
): Promise<{ ok: boolean; gone?: boolean; error?: 'invalid' }> {
  const locale = cruisingLocaleOrDefault(rawLocale);
  const parsed = reportInputSchema.safeParse(rawInput);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const input = parsed.data;
  const reason = SWIPE_REPORT_REASONS.find(
    (value): value is SwipeReportReason => value === input.reason,
  );
  if (!UUID.test(input.liveId) || !reason) return { ok: false, error: 'invalid' };
  if (input.commentId !== undefined && !UUID.test(input.commentId)) {
    return { ok: false, error: 'invalid' };
  }
  const details = input.details?.trim();
  try {
    await reportSwipe({
      liveId: input.liveId,
      ...(input.commentId ? { commentId: input.commentId } : {}),
      reason,
      ...(details ? { details: details.slice(0, 1000) } : {}),
      block: input.block === true,
    });
  } catch (error) {
    // 404: the API no longer takes a report for this Live (its answer, shown as it is).
    return { ok: false, gone: isApiError(error) && error.status === 404 };
  }
  revalidatePath(`/${locale}/swipe/live`);
  return { ok: true };
}

/** What the share sheet shows of a match: who, and nothing else. */
export type ShareTarget = {
  id: string;
  nickname: string;
  verified: boolean;
  photoId: string | null;
};

/** The person's matches, for the share sheet; it pages them on screen, 30 at a time. */
export async function shareTargetsAction(): Promise<
  { ok: true; items: ShareTarget[] } | { ok: false }
> {
  try {
    const matches = await listSwipeMatches();
    return {
      ok: true,
      items: matches
        .filter((match) => match.partner.nickname)
        .map((match) => ({
          id: match.id,
          nickname: match.partner.nickname,
          verified: match.partner.verified,
          photoId: match.partner.photoId,
        })),
    };
  } catch {
    return { ok: false };
  }
}

/** Sends a Live to one match as a message of its own (the API answers 404 to every refusal). */
export async function shareLiveAction(matchId: unknown, liveId: unknown): Promise<{ ok: boolean }> {
  if (typeof matchId !== 'string' || typeof liveId !== 'string') return { ok: false };
  if (!UUID.test(matchId) || !UUID.test(liveId)) return { ok: false };
  try {
    await shareLiveInChat(matchId, liveId);
    return { ok: true };
  } catch {
    return { ok: false };
  }
}
