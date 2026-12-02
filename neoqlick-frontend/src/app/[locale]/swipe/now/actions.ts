'use server';

import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { localeOrDefault } from '@/i18n/locale';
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
import {
  NOW_INTENTIONS,
  NOW_LINE_MAX,
  NOW_MINUTES,
  type NowDuration,
  type NowIntention,
} from '@/lib/swipe-now';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CITY_ID = /^[A-Z]{2}-[a-z0-9-]{1,80}$/;

export type StartNowResult =
  { ok: true; list: NowList; mine: MyNow } | { ok: false; message: string; fieldError?: string };

export async function startNowAction(
  rawLocale: string,
  input: { cityId: string; intention: string; line: string; minutes: number },
): Promise<StartNowResult> {
  const locale = localeOrDefault(rawLocale);
  const t = await getTranslations({ locale, namespace: 'Swipe.now.errors' });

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
  const locale = localeOrDefault(rawLocale);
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
  | { ok: false; limit?: boolean; gone?: boolean; message: string };

export async function nowInterestAction(
  rawLocale: string,
  availabilityId: string,
  interested: boolean,
): Promise<NowInterestActionResult> {
  const locale = localeOrDefault(rawLocale);
  const t = await getTranslations({ locale, namespace: 'Swipe.now.errors' });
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
  input: { availabilityId: string; reason: string; details?: string; block?: boolean },
): Promise<{ ok: boolean }> {
  const locale = localeOrDefault(rawLocale);
  const reason = SWIPE_REPORT_REASONS.find(
    (value): value is SwipeReportReason => value === input.reason,
  );
  if (!UUID.test(input.availabilityId) || !reason) return { ok: false };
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
