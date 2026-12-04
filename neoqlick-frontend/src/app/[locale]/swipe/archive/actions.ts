'use server';

import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { localeOrDefault } from '@/i18n/locale';
import type { AppLocale } from '@/i18n/routing';
import { deleteArchived, deleteWholeArchiveStep } from '@/lib/api/swipe-highlights';
import { ARCHIVE_DELETE_MAX } from '@/lib/swipe-highlights';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ArchiveResult =
  { ok: true; deleted: number; more: boolean } | { ok: false; message: string };

function refresh(locale: AppLocale): void {
  revalidatePath(`/${locale}/swipe/archive`);
  revalidatePath(`/${locale}/swipe/me`);
}

/**
 * Deletes the chosen Flashes from the archive and from every Destacado (`POST /swipe/archive/delete`,
 * 1 to 50, one transaction). Ids that are not the caller's are skipped by the API without a sign.
 */
export async function deleteArchivedAction(
  locale: AppLocale,
  ids: string[],
): Promise<ArchiveResult> {
  const safeLocale = localeOrDefault(locale);
  const t = await getTranslations({ locale: safeLocale, namespace: 'Swipe.archive' });
  const unique = [...new Set(ids)];
  if (
    unique.length === 0 ||
    unique.length > ARCHIVE_DELETE_MAX ||
    !unique.every((id) => UUID.test(id))
  ) {
    return { ok: false, message: t('deleteError') };
  }
  try {
    const { deleted } = await deleteArchived(unique);
    refresh(safeLocale);
    return { ok: true, deleted, more: false };
  } catch {
    return { ok: false, message: t('deleteError') };
  }
}

/**
 * One step of "Delete my whole archive" (`DELETE /swipe/archive` with its confirmation word; at most
 * 200 Flashes a call): the page calls it again while `more` is true.
 */
export async function deleteWholeArchiveAction(locale: AppLocale): Promise<ArchiveResult> {
  const safeLocale = localeOrDefault(locale);
  const t = await getTranslations({ locale: safeLocale, namespace: 'Swipe.archive' });
  try {
    const { deleted, more } = await deleteWholeArchiveStep();
    refresh(safeLocale);
    return { ok: true, deleted, more };
  } catch {
    return { ok: false, message: t('deleteError') };
  }
}
