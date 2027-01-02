'use server';

import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { cruisingLocaleOrDefault } from '@/i18n/locale';
import type { AppLocale } from '@/i18n/routing';
import { redirectToCompletion } from '@/lib/account-complete';
import { isAccountIncomplete, isApiError } from '@/lib/api/errors';
import { SWIPE_REPORT_REASONS, type SwipeReportReason } from '@/lib/api/swipe';
import { ANSWER_MAX } from '@/lib/flash-composer/limits';
import {
  blockFlashAuthor,
  blockFlashViewer,
  deleteFlash,
  deleteFlashAnswer,
  listFlashAnswers,
  listFlashViewersPage,
  openFlash,
  putFlashAnswer,
  reactToFlash,
  replyToFlash,
  reportFlash,
  reportFlashAnswer,
  unreactToFlash,
  type AnswerSheetSticker,
  type FlashViewer,
  type OpenedFlash,
} from '@/lib/api/swipe-social';
import {
  answerFailure,
  type AnswerFailure,
  type StickerAnswer,
  type StickerResults,
} from '@/lib/flash-stickers';
import {
  REACTION_KINDS,
  SHEET_MAX_PAGES,
  SHEET_PAGE_SIZE,
  type ReactionKind,
} from '@/lib/swipe-flash';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VIEWER_REF = /^[0-9a-f]{24}$/;

/** What pressing Open on one Flash answers: the token of its file, or why there is none. */
export type OpenFlashResult =
  | { status: 'showing'; opened: OpenedFlash }
  | { status: 'gone' }
  | { status: 'limit'; message: string }
  | { status: 'error'; message: string };

/**
 * Opens one Flash (`POST /swipe/flashes/:id/view`, which lists the viewer for the author). The
 * viewer calls it only for the Flash that is on screen, after the person pressed Open: never for
 * the next one, so nobody is listed for a Flash they did not reach.
 */
export async function openFlashAction(locale: AppLocale, id: string): Promise<OpenFlashResult> {
  const safeLocale = cruisingLocaleOrDefault(locale);
  const t = await getTranslations({ locale: safeLocale, namespace: 'Swipe.flash.viewer' });
  if (!UUID.test(id)) return { status: 'gone' };
  try {
    const opened = await openFlash(id);
    return { status: 'showing', opened };
  } catch (error) {
    if (isAccountIncomplete(error)) redirectToCompletion(safeLocale, 'swipe');
    if (isApiError(error)) {
      if (error.status === 404) return { status: 'gone' };
      if (error.status === 429) return { status: 'limit', message: t('waitAMinute') };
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
  const safeLocale = cruisingLocaleOrDefault(locale);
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
  const safeLocale = cruisingLocaleOrDefault(locale);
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
  const safeLocale = cruisingLocaleOrDefault(locale);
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
  const safeLocale = cruisingLocaleOrDefault(locale);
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

/** One page of the people of the activity sheet, newest first. */
export type ViewersResult =
  | { ok: true; items: FlashViewer[]; total: number; page: number; totalPages: number }
  | { ok: false; message: string };

/**
 * One page of who opened one of my own live Flashes (`GET /swipe/flashes/:id/viewers`, 20 a page),
 * for the activity sheet. The sheet refreshes with page 1 only and loads older
 * people one page at a time ("See more"). It only reads the author's own list: it never makes anyone
 * "seen" and never calls the view of a Flash. The API answers 404 for a Flash that is not mine or
 * not live.
 */
export async function listViewersAction(
  locale: AppLocale,
  flashId: string,
  page: number,
): Promise<ViewersResult> {
  const safeLocale = cruisingLocaleOrDefault(locale);
  const tw = await getTranslations({ locale: safeLocale, namespace: 'Swipe.flash.viewers' });
  if (!UUID.test(flashId)) return { ok: false, message: tw('loadError') };
  const wanted = Math.min(Math.max(1, Math.trunc(Number(page)) || 1), SHEET_MAX_PAGES);
  try {
    const list = await listFlashViewersPage(flashId, wanted, SHEET_PAGE_SIZE);
    return {
      ok: true,
      items: list.items,
      total: list.total,
      page: wanted,
      totalPages: list.totalPages,
    };
  } catch {
    return { ok: false, message: tw('loadError') };
  }
}

/** Blocks a person of the list of my own Flash, in the three apps (their account id is never sent). */
export async function blockViewerFromSheetAction(
  locale: AppLocale,
  flashId: string,
  viewerRef: string,
): Promise<ActionResult> {
  const safeLocale = cruisingLocaleOrDefault(locale);
  const tw = await getTranslations({ locale: safeLocale, namespace: 'Swipe.flash.viewers' });
  if (!UUID.test(flashId) || !VIEWER_REF.test(viewerRef)) {
    return { ok: false, message: tw('blockError') };
  }
  try {
    await blockFlashViewer(flashId, viewerRef);
  } catch {
    return { ok: false, message: tw('blockError') };
  }
  revalidatePath(`/${safeLocale}/swipe/my-flashes`);
  return { ok: true };
}

/** Ends one of my own Flashes from the viewer (`DELETE /swipe/flashes/:id`): the file goes. */
export async function deleteOwnFlashAction(locale: AppLocale, id: string): Promise<ActionResult> {
  const safeLocale = cruisingLocaleOrDefault(locale);
  const t = await getTranslations({ locale: safeLocale, namespace: 'Swipe.flash.viewer' });
  if (!UUID.test(id)) return { ok: false, message: t('deleteError') };
  try {
    await deleteFlash(id);
  } catch {
    return { ok: false, message: t('deleteError') };
  }
  revalidatePath(`/${safeLocale}/swipe/my-flashes`);
  revalidatePath(`/${safeLocale}/swipe/deck`);
  return { ok: true };
}

// ---- Interactive stickers ----------------------------------------------------------------------

const STICKER_ID = UUID;

/** What answering one sticker came to: the API's own words (my answer and results) or why not. */
export type AnswerResult =
  | { ok: true; myAnswer: StickerAnswer; results: StickerResults }
  | { ok: false; why: AnswerFailure };

/**
 * Sends my answer to one sticker of the Flash on screen (`PUT .../answers/:stickerId`). The answer
 * is final on the API: a second one is 409, which the viewer shows as answered. The text of a
 * question never goes into a log, a cookie or an address of ours.
 */
export async function answerStickerAction(
  flashId: string,
  stickerId: string,
  input: { choice: number } | { text: string },
): Promise<AnswerResult> {
  if (!UUID.test(flashId) || !STICKER_ID.test(stickerId)) return { ok: false, why: 'gone' };
  if ('text' in input) {
    const text = input.text.trim();
    if (text === '' || Array.from(text).length > ANSWER_MAX) return { ok: false, why: 'failed' };
    input = { text };
  } else if (!Number.isInteger(input.choice) || input.choice < 0 || input.choice > 100) {
    return { ok: false, why: 'failed' };
  }
  try {
    const reply = await putFlashAnswer(flashId, stickerId, input);
    const mine = reply.myAnswer as Record<string, unknown> | null;
    const myAnswer: StickerAnswer =
      mine && typeof mine.choice === 'number'
        ? { choice: mine.choice }
        : mine && typeof mine.text === 'string'
          ? { text: mine.text }
          : 'text' in input
            ? { text: input.text }
            : { choice: input.choice };
    return { ok: true, myAnswer, results: readResults(reply.results) };
  } catch (error) {
    if (isAccountIncomplete(error)) return { ok: false, why: 'failed' };
    if (isApiError(error)) return { ok: false, why: answerFailure(error.status, error.code) };
    return { ok: false, why: 'failed' };
  }
}

function readResults(value: unknown): StickerResults {
  if (typeof value !== 'object' || value === null) return null;
  const { percent, average } = value as { percent?: unknown; average?: unknown };
  if (
    Array.isArray(percent) &&
    percent.length === 2 &&
    percent.every((n) => typeof n === 'number')
  ) {
    return { percent: [percent[0] as number, percent[1] as number] };
  }
  if (typeof average === 'number') return { average };
  return null;
}

/** Withdraws my answer to a question (a tombstone: it can never be answered again). */
export async function withdrawAnswerAction(flashId: string, stickerId: string): Promise<boolean> {
  if (!UUID.test(flashId) || !STICKER_ID.test(stickerId)) return false;
  try {
    await deleteFlashAnswer(flashId, stickerId);
    return true;
  } catch {
    return false;
  }
}

/** A page of the answers to one of my own live Flashes, for the activity sheet. */
export type AnswersResult = { ok: true; stickers: AnswerSheetSticker[] } | { ok: false };

export async function listAnswersAction(flashId: string, page: number): Promise<AnswersResult> {
  if (!UUID.test(flashId)) return { ok: false };
  const wanted = Math.min(Math.max(1, Math.trunc(Number(page)) || 1), SHEET_MAX_PAGES);
  try {
    return { ok: true, stickers: await listFlashAnswers(flashId, wanted) };
  } catch {
    return { ok: false };
  }
}

/** Reports the answer of a person to one of my questions, optionally blocking them too. */
export async function reportAnswerAction(
  flashId: string,
  ref: string,
  input: { reason: string; details?: string; block?: boolean },
): Promise<{ ok: true } | { ok: false; why: 'tooMany' | 'failed' }> {
  const reason = SWIPE_REPORT_REASONS.find((r) => r === input.reason) as
    SwipeReportReason | undefined;
  if (!UUID.test(flashId) || !VIEWER_REF.test(ref) || !reason) return { ok: false, why: 'failed' };
  try {
    await reportFlashAnswer(flashId, ref, {
      reason,
      details: input.details?.trim() || undefined,
      block: input.block === true,
    });
    return { ok: true };
  } catch (error) {
    return { ok: false, why: isApiError(error) && error.status === 429 ? 'tooMany' : 'failed' };
  }
}
