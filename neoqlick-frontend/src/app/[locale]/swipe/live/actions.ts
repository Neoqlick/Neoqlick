'use server';

import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { localeOrDefault } from '@/i18n/locale';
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
import { LIVE_TITLE_MAX } from '@/lib/swipe-live';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
  { ok: true; stream: LiveCard; ticket: LiveTicket } | { ok: false; message: string };

export async function startLiveAction(
  rawLocale: string,
  input: { title: string; audience: string; consent: boolean; ackScreenshots: boolean },
): Promise<StartLiveResult> {
  const locale = localeOrDefault(rawLocale);
  const t = await getTranslations({ locale, namespace: 'Swipe.live.errors' });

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
      if (error.status === 429) return { ok: false, message: t('dailyLimit') };
    }
    return { ok: false, message: t('generic') };
  }
}

export type LiveTicketResult =
  { ok: true; ticket: LiveTicket } | { ok: false; reason: 'gone' | 'kicked' | 'error' };

export async function liveTicketAction(streamId: string): Promise<LiveTicketResult> {
  if (!UUID.test(streamId)) return { ok: false, reason: 'gone' };
  try {
    return { ok: true, ticket: await issueLiveTicket(streamId) };
  } catch (error) {
    if (isApiError(error)) {
      if (error.status === 404) return { ok: false, reason: 'gone' };
      if (error.status === 403) return { ok: false, reason: 'kicked' };
    }
    return { ok: false, reason: 'error' };
  }
}

export async function endLiveAction(rawLocale: string, streamId: string): Promise<{ ok: boolean }> {
  const locale = localeOrDefault(rawLocale);
  if (!UUID.test(streamId)) return { ok: false };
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
  input: { liveId: string; reason: string; details?: string; block?: boolean },
): Promise<{ ok: boolean }> {
  const locale = localeOrDefault(rawLocale);
  const reason = SWIPE_REPORT_REASONS.find(
    (value): value is SwipeReportReason => value === input.reason,
  );
  if (!UUID.test(input.liveId) || !reason) return { ok: false };
  const details = input.details?.trim();
  try {
    await reportSwipe({
      liveId: input.liveId,
      reason,
      ...(details ? { details: details.slice(0, 1000) } : {}),
      block: input.block === true,
    });
  } catch {
    return { ok: false };
  }
  revalidatePath(`/${locale}/swipe/live`);
  return { ok: true };
}
