'use server';

import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { cruisingLocaleOrDefault } from '@/i18n/locale';
import { isApiError } from '@/lib/api/errors';
import { reportSwipe, SWIPE_REPORT_REASONS, type SwipeReportReason } from '@/lib/api/swipe';
import {
  getNowList,
  sendNowInterest,
  startNow,
  stopNow,
  type MyNow,
  type NowList,
} from '@/lib/api/swipe-social';
import { z } from 'zod';
import {
  NOW_INTENTIONS,
  NOW_LINE_MAX,
  NOW_MINUTES,
  type NowDuration,
  type NowIntention,
} from '@/lib/swipe-now';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CITY_ID = /^[A-Z]{2}-[a-z0-9-]{1,80}$/;

/** What a Server Action is sent can be anything: the shape is checked before it is used. */
const startInputSchema = z.object({
  cityId: z.string(),
  intention: z.string(),
  line: z.string(),
  minutes: z.number(),
});
const reportInputSchema = z.object({
  availabilityId: z.string(),
  reason: z.string(),
  details: z.string().optional(),
  block: z.boolean().optional(),
});

export type StartNowResult =
  | { ok: true; list: NowList; mine: MyNow }
  | { ok: false; message: string; fieldError?: string; error?: 'invalid' };

export async function startNowAction(
  rawLocale: string,
  rawInput: unknown,
): Promise<StartNowResult> {
  const locale = cruisingLocaleOrDefault(rawLocale);
  const t = await getTranslations({ locale, namespace: 'Swipe.now.errors' });

  const parsed = startInputSchema.safeParse(rawInput);
  if (!parsed.success) return { ok: false, error: 'invalid', message: t('generic') };
  const input = parsed.data;

  const cityId = input.cityId.trim();
  const intention = NOW_INTENTIONS.find(
    (value): value is NowIntention => value === input.intention,
  );
  const minutes = NOW_MINUTES.find((value): value is NowDuration => value === input.minutes);
  const cleanLine = input.line.replace(/\r\n?/g, ' ').trim();

  if (!CITY_ID.test(cityId)) return { ok: false, message: t('city') };
  if (!intention) return { ok: false, message: t('generic') };
  if (!minutes) return { ok: false, message: t('generic') };
  if (cleanLine.length > NOW_LINE_MAX) {
    return { ok: false, message: t('lineTooLong', { max: NOW_LINE_MAX }), fieldError: 'line' };
  }

  try {
    const mine = await startNow({
      cityId,
      intention,
      ...(cleanLine ? { line: cleanLine } : {}),
      minutes,
    });
    const list = await getNowList().catch(() => ({ mine, waiting: true, items: [] }));
    revalidatePath(`/${locale}/swipe/now`);
    return { ok: true, mine, list };
  } catch (error) {
    if (isApiError(error)) {
      if (error.status === 400) {
        return { ok: false, message: t('lineForbidden'), fieldError: 'line' };
      }
      if (error.status === 403) return { ok: false, message: t('cannotStart') };
      if (error.status === 404) return { ok: false, message: t('cityClosed') };
      if (error.status === 409) {
        if (error.code === 'NOW_HIDDEN') return { ok: false, message: t('hidden') };
        if (error.code === 'NOW_ACTIVE') return { ok: false, message: t('alreadyOn') };
        return { ok: false, message: t('cannotStart') };
      }
      if (error.status === 429) return { ok: false, message: t('dailyLimit') };
    }
    return { ok: false, message: t('generic') };
  }
}

export async function stopNowAction(rawLocale: string): Promise<{ ok: boolean }> {
  const locale = cruisingLocaleOrDefault(rawLocale);
  try {
    await stopNow();
  } catch {
    return { ok: false };
  }
  revalidatePath(`/${locale}/swipe/now`);
  return { ok: true };
}

export async function refreshNowAction(): Promise<
  { ok: true; list: NowList } | { ok: false; closed: boolean }
> {
  try {
    return { ok: true, list: await getNowList() };
  } catch (error) {
    return { ok: false, closed: isApiError(error) && error.status === 404 };
  }
}

export type NowInterestActionResult =
  | { ok: true; match: { id: string; nickname: string } | null }
  | { ok: false; limit?: boolean; gone?: boolean; message: string; error?: 'invalid' };

export async function nowInterestAction(
  rawLocale: string,
  availabilityId: unknown,
  interested: unknown,
): Promise<NowInterestActionResult> {
  const locale = cruisingLocaleOrDefault(rawLocale);
  const t = await getTranslations({ locale, namespace: 'Swipe.now.errors' });
  if (typeof availabilityId !== 'string' || typeof interested !== 'boolean') {
    return { ok: false, error: 'invalid', message: t('generic') };
  }
  if (!UUID.test(availabilityId)) return { ok: false, gone: true, message: t('gone') };
  try {
    const result = await sendNowInterest(availabilityId, interested);
    if (result.match) {
      revalidatePath(`/${locale}/swipe/matches`);
    }
    return { ok: true, match: result.match };
  } catch (error) {
    if (isApiError(error)) {
      if (error.status === 404) return { ok: false, gone: true, message: t('gone') };
      if (error.status === 429) return { ok: false, limit: true, message: t('choiceLimit') };
    }
    return { ok: false, message: t('generic') };
  }
}

export async function reportNowAction(
  rawLocale: string,
  rawInput: unknown,
): Promise<{ ok: boolean; error?: 'invalid' }> {
  const locale = cruisingLocaleOrDefault(rawLocale);
  const parsed = reportInputSchema.safeParse(rawInput);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const input = parsed.data;
  const reason = SWIPE_REPORT_REASONS.find(
    (value): value is SwipeReportReason => value === input.reason,
  );
  if (!UUID.test(input.availabilityId) || !reason) return { ok: false, error: 'invalid' };
  const details = input.details?.trim();
  try {
    await reportSwipe({
      availabilityId: input.availabilityId,
      reason,
      ...(details ? { details: details.slice(0, 1000) } : {}),
      block: input.block === true,
    });
  } catch {
    return { ok: false };
  }
  revalidatePath(`/${locale}/swipe/now`);
  return { ok: true };
}
