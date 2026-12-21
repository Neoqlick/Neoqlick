'use server';

import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { cruisingLocaleOrDefault } from '@/i18n/locale';
import { isApiError } from '@/lib/api/errors';
import { reportSwipe, SWIPE_REPORT_REASONS, type SwipeReportReason } from '@/lib/api/swipe';
import {
  endLiveStream,
  issueLiveTicket,
  listLiveStreams,
  startLiveStream,
  type LiveCard,
  type LiveTicket,
} from '@/lib/api/swipe-social';
import { z } from 'zod';
import { LIVE_TITLE_MAX } from '@/lib/swipe-live';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What a Server Action is sent can be anything: the shape is checked before it is used. */
const startInputSchema = z.object({
  title: z.string(),
  audience: z.string(),
  consent: z.boolean(),
  ackScreenshots: z.boolean(),
});
const reportInputSchema = z.object({
  liveId: z.string(),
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

  const cleanTitle = input.title.replace(/[\r\n]+/g, ' ').trim();
  const audience = input.audience === 'MATCHES' ? 'MATCHES' : 'DECK';
  if (!cleanTitle || cleanTitle.length > LIVE_TITLE_MAX) {
    return { ok: false, message: t('titleRequired', { max: LIVE_TITLE_MAX }) };
  }
  if (!input.consent || !input.ackScreenshots) {
    return { ok: false, message: t('consentRequired') };
  }

  try {
    const stream = await startLiveStream({
      title: cleanTitle,
      audience,
      consent: true,
      ackScreenshots: true,
    });
    const ticket = await issueLiveTicket(stream.id);
    revalidatePath(`/${locale}/swipe/live`);
    return { ok: true, stream, ticket };
  } catch (error) {
    if (isApiError(error)) {
      if (error.status === 400) return { ok: false, message: t('titleForbidden') };
      if (error.status === 403) return { ok: false, message: t('cannotStart') };
      if (error.status === 409) return { ok: false, message: t('alreadyLive') };
      if (error.status === 429) return { ok: false, message: t('tooMany') };
      if (error.status === 503) {
        return { ok: false, message: t(error.code === 'LIVE_CAPACITY' ? 'busy' : 'unavailable') };
      }
    }
    return { ok: false, message: t('generic') };
  }
}

export type LiveTicketResult =
  | { ok: true; ticket: LiveTicket }
  | { ok: false; reason: 'gone' | 'kicked' | 'error' | 'busy' | 'unavailable' };

export async function liveTicketAction(streamId: unknown): Promise<LiveTicketResult> {
  if (typeof streamId !== 'string' || !UUID.test(streamId)) return { ok: false, reason: 'gone' };
  try {
    return { ok: true, ticket: await issueLiveTicket(streamId) };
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
  const details = input.details?.trim();
  try {
    await reportSwipe({
      liveId: input.liveId,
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
