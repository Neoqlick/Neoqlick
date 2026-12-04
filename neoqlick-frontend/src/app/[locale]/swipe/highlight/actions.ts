'use server';

import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { localeOrDefault } from '@/i18n/locale';
import type { AppLocale } from '@/i18n/routing';
import { isApiError } from '@/lib/api/errors';
import { SWIPE_REPORT_REASONS, type SwipeReportReason } from '@/lib/api/swipe';
import {
  blockHighlightAuthor,
  createHighlight,
  deleteHighlight,
  getHighlight,
  listMyHighlights,
  reportHighlightItem,
  updateHighlight,
  type CoverInput,
} from '@/lib/api/swipe-highlights';
import {
  HIGHLIGHT_ITEMS_MAX,
  highlightRefusal,
  titleOf,
  type HighlightRefusal,
  type MyHighlight,
} from '@/lib/swipe-highlights';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Refused = { ok: false; refusal: HighlightRefusal; message: string };
export type Done<T = object> = ({ ok: true } & T) | Refused;

/** A crop as the cover takes it: four fractions of the picture, inside it. */
export type CoverCrop = { x: number; y: number; w: number; h: number };

async function refusalOf(locale: AppLocale, error: unknown): Promise<Refused> {
  const t = await getTranslations({ locale, namespace: 'Swipe.highlights.errors' });
  const refusal = isApiError(error)
    ? highlightRefusal(error.status, error.code, error.fieldErrors)
    : highlightRefusal(0, undefined);
  return { ok: false, refusal, message: t(refusal) };
}

function badInput(locale: AppLocale): Promise<Refused> {
  return refusalOf(locale, null);
}

function cleanCrop(crop: CoverCrop | undefined): CoverCrop | undefined | 'bad' {
  if (crop === undefined) return undefined;
  const numbers = [crop.x, crop.y, crop.w, crop.h];
  if (!numbers.every((n) => typeof n === 'number' && Number.isFinite(n))) return 'bad';
  if (crop.x < 0 || crop.y < 0 || crop.w <= 0 || crop.h <= 0) return 'bad';
  if (crop.x + crop.w > 1.001 || crop.y + crop.h > 1.001) return 'bad';
  return { x: crop.x, y: crop.y, w: crop.w, h: crop.h };
}

function coverOf(flashId: string, crop: CoverCrop | undefined): CoverInput | null {
  if (!UUID.test(flashId)) return null;
  const clean = cleanCrop(crop);
  if (clean === 'bad') return null;
  return clean ? { flashId, crop: clean } : { flashId };
}

function refresh(locale: AppLocale): void {
  revalidatePath(`/${locale}/swipe/me`);
  revalidatePath(`/${locale}/swipe/archive`);
}

/** The author's own Destacados, for the picker: their name, count and cover. */
export async function listMyHighlightsAction(
  locale: AppLocale,
): Promise<Done<{ items: MyHighlight[] }>> {
  const safeLocale = localeOrDefault(locale);
  try {
    return { ok: true, items: await listMyHighlights() };
  } catch (error) {
    return refusalOf(safeLocale, error);
  }
}

/** Makes a Destacado of the given Flashes, with the cover the person chose (a crop of one, or the whole). */
export async function createHighlightAction(
  locale: AppLocale,
  input: { title: string; flashIds: string[]; coverFlashId: string; crop?: CoverCrop },
): Promise<Done<{ id: string; title: string }>> {
  const safeLocale = localeOrDefault(locale);
  const ids = [...new Set(input.flashIds)];
  const cover = coverOf(input.coverFlashId, input.crop);
  if (
    ids.length === 0 ||
    ids.length > HIGHLIGHT_ITEMS_MAX ||
    !ids.every((id) => UUID.test(id)) ||
    !cover ||
    !ids.includes(cover.flashId)
  ) {
    return badInput(safeLocale);
  }
  const title = titleOf(input.title);
  try {
    const { id } = await createHighlight({ title, flashIds: ids, cover });
    refresh(safeLocale);
    return { ok: true, id, title };
  } catch (error) {
    return refusalOf(safeLocale, error);
  }
}

/** Adds Flashes to a Destacado that exists (`PATCH` with `add`). */
export async function addToHighlightAction(
  locale: AppLocale,
  highlightId: string,
  flashIds: string[],
): Promise<Done> {
  const safeLocale = localeOrDefault(locale);
  const ids = [...new Set(flashIds)];
  if (
    !UUID.test(highlightId) ||
    ids.length === 0 ||
    ids.length > HIGHLIGHT_ITEMS_MAX ||
    !ids.every((id) => UUID.test(id))
  ) {
    return badInput(safeLocale);
  }
  try {
    await updateHighlight(highlightId, { add: ids });
    refresh(safeLocale);
    return { ok: true };
  } catch (error) {
    return refusalOf(safeLocale, error);
  }
}

/** Edits a Destacado: its name, its cover and the Flashes taken out of it (each part is optional). */
export async function editHighlightAction(
  locale: AppLocale,
  highlightId: string,
  edit: { title?: string; coverFlashId?: string; crop?: CoverCrop; remove?: string[] },
): Promise<Done<{ deleted: boolean }>> {
  const safeLocale = localeOrDefault(locale);
  if (!UUID.test(highlightId)) return badInput(safeLocale);
  const patch: Parameters<typeof updateHighlight>[1] = {};
  if (edit.title !== undefined) patch.title = titleOf(edit.title);
  if (edit.coverFlashId !== undefined) {
    const cover = coverOf(edit.coverFlashId, edit.crop);
    if (!cover) return badInput(safeLocale);
    patch.cover = cover;
  }
  if (edit.remove !== undefined) {
    if (edit.remove.length === 0 || !edit.remove.every((id) => UUID.test(id))) {
      return badInput(safeLocale);
    }
    patch.remove = [...new Set(edit.remove)];
  }
  if (Object.keys(patch).length === 0) return badInput(safeLocale);
  try {
    const result = await updateHighlight(highlightId, patch);
    refresh(safeLocale);
    // Taking out its last Flash deletes the Destacado (the API says so).
    return { ok: true, deleted: result?.deleted === true };
  } catch (error) {
    return refusalOf(safeLocale, error);
  }
}

/** Deletes a Destacado: no Flash goes with it, they fall back to the archive rules. */
export async function deleteHighlightAction(locale: AppLocale, highlightId: string): Promise<Done> {
  const safeLocale = localeOrDefault(locale);
  if (!UUID.test(highlightId)) return badInput(safeLocale);
  try {
    await deleteHighlight(highlightId);
    refresh(safeLocale);
    return { ok: true };
  } catch (error) {
    return refusalOf(safeLocale, error);
  }
}

/** The Flashes of one of my own Destacados, for its editor (what is in it, to take some out). */
export async function readHighlightAction(
  locale: AppLocale,
  highlightId: string,
): Promise<Done<{ items: { id: string }[] }>> {
  const safeLocale = localeOrDefault(locale);
  if (!UUID.test(highlightId)) return badInput(safeLocale);
  try {
    const view = await getHighlight(highlightId);
    return { ok: true, items: view.items.map((item) => ({ id: item.id })) };
  } catch (error) {
    return refusalOf(safeLocale, error);
  }
}

/** The text of a failure of the viewer's own actions on a Destacado (report, block). */
export type ViewerResult = { ok: true } | { ok: false; message: string };

/** Reports one Flash of a Destacado the viewer is watching, optionally blocking its author too. */
export async function reportHighlightItemAction(
  locale: AppLocale,
  highlightId: string,
  flashId: string,
  input: { reason: string; details?: string; block?: boolean },
): Promise<ViewerResult> {
  const safeLocale = localeOrDefault(locale);
  const t = await getTranslations({ locale: safeLocale, namespace: 'Swipe.flash.viewer' });
  const reason = SWIPE_REPORT_REASONS.find((r) => r === input.reason) as
    SwipeReportReason | undefined;
  if (!UUID.test(highlightId) || !UUID.test(flashId) || !reason) {
    return { ok: false, message: t('reportError') };
  }
  try {
    await reportHighlightItem(highlightId, flashId, {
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

/** Blocks the author of a Destacado the viewer may see now (across the three apps). */
export async function blockHighlightAction(
  locale: AppLocale,
  highlightId: string,
): Promise<ViewerResult> {
  const safeLocale = localeOrDefault(locale);
  const t = await getTranslations({ locale: safeLocale, namespace: 'Swipe.flash.viewer' });
  if (!UUID.test(highlightId)) return { ok: false, message: t('blockError') };
  try {
    await blockHighlightAuthor(highlightId);
    revalidatePath(`/${safeLocale}/swipe/deck`);
    return { ok: true };
  } catch {
    return { ok: false, message: t('blockError') };
  }
}
