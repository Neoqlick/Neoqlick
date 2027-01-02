'use server';

import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { cruisingLocaleOrDefault } from '@/i18n/locale';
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
  HIGHLIGHT_REQUEST_MAX,
  IDS_INPUT_MAX,
  idList,
  inChunks,
  isId,
  highlightRefusal,
  titleOf,
  type HighlightRefusal,
  type MyHighlight,
} from '@/lib/swipe-highlights';

export type Refused = {
  ok: false;
  refusal: HighlightRefusal;
  message: string;
  /** A Destacado that was made before a later request failed: the rest is added to it, not to a new one. */
  partial?: { id: string; title: string };
};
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

function cleanCrop(value: unknown): CoverCrop | undefined | 'bad' {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null) return 'bad';
  const crop = value as Record<string, unknown>;
  const { x, y, w, h } = crop;
  if (![x, y, w, h].every((n) => typeof n === 'number' && Number.isFinite(n))) return 'bad';
  const [cx, cy, cw, ch] = [x, y, w, h] as number[];
  if (cx! < 0 || cy! < 0 || cw! <= 0 || ch! <= 0) return 'bad';
  if (cx! + cw! > 1.001 || cy! + ch! > 1.001) return 'bad';
  return { x: cx!, y: cy!, w: cw!, h: ch! };
}

function coverOf(flashId: unknown, crop: unknown): CoverInput | null {
  if (!isId(flashId)) return null;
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
  const safeLocale = cruisingLocaleOrDefault(locale);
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
  const safeLocale = cruisingLocaleOrDefault(locale);
  if (typeof input !== 'object' || input === null) return badInput(safeLocale);
  const listed = idList(input.flashIds, IDS_INPUT_MAX);
  const cover = coverOf(input.coverFlashId, input.crop);
  if (!listed || !cover || !listed.includes(cover.flashId)) return badInput(safeLocale);
  // The cover goes in the first request (the API wants it among the Flashes of the creation); a
  // selection past one request's size is added to the new Destacado in the next ones.
  const ids =
    listed.indexOf(cover.flashId) < HIGHLIGHT_REQUEST_MAX
      ? listed
      : [cover.flashId, ...listed.filter((one) => one !== cover.flashId)];
  const [first = [], ...rest] = inChunks(ids, HIGHLIGHT_REQUEST_MAX);
  const title = titleOf(input.title);
  try {
    const { id } = await createHighlight({ title, flashIds: first, cover });
    try {
      for (const run of rest) await updateHighlight(id, { add: run });
    } catch (error) {
      // It exists with what went in: pressing Create again would make a second one.
      return { ...(await refusalOf(safeLocale, error)), partial: { id, title } };
    } finally {
      refresh(safeLocale);
    }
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
  const safeLocale = cruisingLocaleOrDefault(locale);
  const ids = idList(flashIds, IDS_INPUT_MAX);
  if (!isId(highlightId) || !ids) return badInput(safeLocale);
  try {
    try {
      for (const run of inChunks(ids, HIGHLIGHT_REQUEST_MAX)) {
        await updateHighlight(highlightId, { add: run });
      }
    } finally {
      refresh(safeLocale);
    }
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
  const safeLocale = cruisingLocaleOrDefault(locale);
  if (!isId(highlightId) || typeof edit !== 'object' || edit === null) return badInput(safeLocale);
  const patch: Parameters<typeof updateHighlight>[1] = {};
  if (edit.title !== undefined) patch.title = titleOf(edit.title);
  if (edit.coverFlashId !== undefined) {
    const cover = coverOf(edit.coverFlashId, edit.crop);
    if (!cover) return badInput(safeLocale);
    patch.cover = cover;
  }
  if (edit.remove !== undefined) {
    const remove = idList(edit.remove, HIGHLIGHT_REQUEST_MAX);
    if (!remove) return badInput(safeLocale);
    patch.remove = remove;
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
  const safeLocale = cruisingLocaleOrDefault(locale);
  if (!isId(highlightId)) return badInput(safeLocale);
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
  const safeLocale = cruisingLocaleOrDefault(locale);
  if (!isId(highlightId)) return badInput(safeLocale);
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
  const safeLocale = cruisingLocaleOrDefault(locale);
  const t = await getTranslations({ locale: safeLocale, namespace: 'Swipe.flash.viewer' });
  const reason = SWIPE_REPORT_REASONS.find((r) => r === input?.reason) as
    SwipeReportReason | undefined;
  if (!isId(highlightId) || !isId(flashId) || !reason) {
    return { ok: false, message: t('reportError') };
  }
  try {
    await reportHighlightItem(highlightId, flashId, {
      reason,
      details: typeof input.details === 'string' ? input.details.trim() || undefined : undefined,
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
  const safeLocale = cruisingLocaleOrDefault(locale);
  const t = await getTranslations({ locale: safeLocale, namespace: 'Swipe.flash.viewer' });
  if (!isId(highlightId)) return { ok: false, message: t('blockError') };
  try {
    await blockHighlightAuthor(highlightId);
    revalidatePath(`/${safeLocale}/swipe/deck`);
    return { ok: true };
  } catch {
    return { ok: false, message: t('blockError') };
  }
}
