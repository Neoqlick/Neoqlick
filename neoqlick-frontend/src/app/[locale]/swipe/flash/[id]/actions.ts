'use server';

import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { localeOrDefault } from '@/i18n/locale';
import type { AppLocale } from '@/i18n/routing';
import { redirectToCompletion } from '@/lib/account-complete';
import { isAccountIncomplete, isApiError } from '@/lib/api/errors';
import { SWIPE_REPORT_REASONS, type SwipeReportReason } from '@/lib/api/swipe';
import {
  blockFlashAuthor,
  openFlash,
  reactToFlash,
  replyToFlash,
  reportFlash,
  unreactToFlash,
  type OpenedFlash,
} from '@/lib/api/swipe-social';
import { REACTION_KINDS, type ReactionKind } from '@/lib/swipe-flash';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What pressing Open on one Flash answers: the token of its file, or why there is none. */
export type OpenFlashResult =
  | { status: 'showing'; opened: OpenedFlash }
  | { status: 'gone' }
  | { status: 'limit'; message: string }
  | { status: 'error'; message: string };

/**
 * Opens one Flash (`POST /swipe/flashes/:id/view`, which lists the viewer for the author). The
 * viewer calls it only for the Flash that is on screen, after the person pressed Open: never for
 * the next one, so nobody is listed for a Flash they did not reach (6.2.1.18 rule 13).
 */
export async function openFlashAction(locale: AppLocale, id: string): Promise<OpenFlashResult> {
  const safeLocale = localeOrDefault(locale);
  const t = await getTranslations({ locale: safeLocale, namespace: 'Swipe.flash.viewer' });
  if (!UUID.test(id)) return { status: 'gone' };
  try {
    const opened = await openFlash(id);
    return { status: 'showing', opened };
  } catch (error) {
    if (isAccountIncomplete(error)) redirectToCompletion(safeLocale, 'swipe');
    if (isApiError(error)) {
      if (error.status === 404) return { status: 'gone' };
      if (error.status === 429) return { status: 'limit', message: t('tooManyOpens') };
    }
    return { status: 'error', message: t('openError') };
  }
}

export type ActionResult = { ok: true } | { ok: false; message: string };

/** Sets, changes or clears my reaction to an opened Flash. */
export async function reactFlashAction(
  locale: AppLocale,
  id: string,
  kind: ReactionKind | null,
): Promise<ActionResult> {
  const safeLocale = localeOrDefault(locale);
  const t = await getTranslations({ locale: safeLocale, namespace: 'Swipe.flash.viewer' });
  if (!UUID.test(id)) return { ok: false, message: t('reactionError') };
  if (kind !== null && !REACTION_KINDS.includes(kind)) {
    return { ok: false, message: t('reactionError') };
  }
  try {
    if (kind === null) await unreactToFlash(id);
    else await reactToFlash(id, kind);
    return { ok: true };
  } catch {
    return { ok: false, message: t('reactionError') };
  }
}

/** Sends a reply to a match's Flash into their chat. */
export async function replyFlashAction(
  locale: AppLocale,
  matchId: string,
  flashId: string,
  text: string,
): Promise<{ ok: true } | { ok: false; message: string; contactBlocked?: boolean }> {
  const safeLocale = localeOrDefault(locale);
  const t = await getTranslations({ locale: safeLocale, namespace: 'Swipe.flash.viewer' });
  const clean = text.trim();
  if (!UUID.test(matchId) || !UUID.test(flashId) || !clean || clean.length > 1000) {
    return { ok: false, message: t('replyError') };
  }
  try {
    await replyToFlash(matchId, flashId, clean);
    revalidatePath(`/${safeLocale}/swipe/matches/${matchId}`);
    return { ok: true };
  } catch (error) {
    if (isApiError(error) && error.status === 400 && /contact/i.test(error.detail ?? '')) {
      return { ok: false, message: t('replyContactBlocked'), contactBlocked: true };
    }
    return { ok: false, message: t('replyError') };
  }
}

/** Reports an opened Flash, optionally blocking the author at the same time. */
export async function reportFlashAction(
  locale: AppLocale,
  flashId: string,
  input: { reason: string; details?: string; block?: boolean },
): Promise<ActionResult> {
  const safeLocale = localeOrDefault(locale);
  const t = await getTranslations({ locale: safeLocale, namespace: 'Swipe.flash.viewer' });
  const reason = SWIPE_REPORT_REASONS.find((r) => r === input.reason) as
    SwipeReportReason | undefined;
  if (!UUID.test(flashId) || !reason) return { ok: false, message: t('reportError') };
  try {
    await reportFlash({
      flashId,
      reason,
      details: input.details?.trim() || undefined,
      block: input.block === true,
    });
    revalidatePath(`/${safeLocale}/swipe/deck`);
    return { ok: true };
  } catch {
    return { ok: false, message: t('reportError') };
  }
}

/** Blocks the author of an opened Flash across all three 18+ apps. */
export async function blockFlashAction(locale: AppLocale, flashId: string): Promise<ActionResult> {
  const safeLocale = localeOrDefault(locale);
  const t = await getTranslations({ locale: safeLocale, namespace: 'Swipe.flash.viewer' });
  if (!UUID.test(flashId)) return { ok: false, message: t('blockError') };
  try {
    await blockFlashAuthor(flashId);
    revalidatePath(`/${safeLocale}/swipe/deck`);
    return { ok: true };
  } catch {
    return { ok: false, message: t('blockError') };
  }
}
