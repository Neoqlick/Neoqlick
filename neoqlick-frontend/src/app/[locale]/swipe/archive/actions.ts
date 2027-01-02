'use server';

import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { cruisingLocaleOrDefault } from '@/i18n/locale';
import type { AppLocale } from '@/i18n/routing';
import { deleteArchived, deleteWholeArchiveStep } from '@/lib/api/swipe-highlights';
import {
  ARCHIVE_DELETE_REQUEST_MAX,
  IDS_INPUT_MAX,
  idList,
  inChunks,
} from '@/lib/swipe-highlights';

export type ArchiveResult =
  { ok: true; deleted: number; more: boolean } | { ok: false; message: string };

function refresh(locale: AppLocale): void {
  revalidatePath(`/${locale}/swipe/archive`);
  revalidatePath(`/${locale}/swipe/me`);
}

/**
 * Deletes the chosen Flashes from the archive and from every Destacado (`POST /swipe/archive/delete`,
 * 1 to 50 a request, one transaction each, so a longer selection goes in several). Ids that are not
 * the caller's are skipped by the API without a sign.
 */
export async function deleteArchivedAction(
  locale: AppLocale,
  ids: string[],
): Promise<ArchiveResult> {
  const safeLocale = cruisingLocaleOrDefault(locale);
  const t = await getTranslations({ locale: safeLocale, namespace: 'Swipe.archive' });
  // Whatever the browser sent: an array of ids, or an error (never a throw).
  const unique = idList(ids, IDS_INPUT_MAX);
  if (!unique) return { ok: false, message: t('deleteError') };
  let deleted = 0;
  try {
    for (const run of inChunks(unique, ARCHIVE_DELETE_REQUEST_MAX)) {
      deleted += (await deleteArchived(run)).deleted;
    }
    refresh(safeLocale);
    return { ok: true, deleted, more: false };
  } catch {
    // Earlier runs may have gone before a later one failed: the page shows what is left.
    if (deleted > 0) refresh(safeLocale);
    return { ok: false, message: t('deleteError') };
  }
}

/**
 * One step of "Delete my whole archive" (`DELETE /swipe/archive` with its confirmation word; at most
 * 200 Flashes a call): the page calls it again while `more` is true.
 */
export async function deleteWholeArchiveAction(locale: AppLocale): Promise<ArchiveResult> {
  const safeLocale = cruisingLocaleOrDefault(locale);
  const t = await getTranslations({ locale: safeLocale, namespace: 'Swipe.archive' });
  try {
    const { deleted, more } = await deleteWholeArchiveStep();
    refresh(safeLocale);
    return { ok: true, deleted, more };
  } catch {
    return { ok: false, message: t('deleteError') };
  }
}
