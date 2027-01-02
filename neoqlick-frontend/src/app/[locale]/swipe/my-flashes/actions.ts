'use server';

import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { cruisingLocaleOrDefault } from '@/i18n/locale';
import type { AppLocale } from '@/i18n/routing';
import { listSwipeMatches } from '@/lib/api/swipe';
import { blockFlashViewer, deleteFlash, listMyFlashes } from '@/lib/api/swipe-social';
import type { FormState } from '@/lib/forms';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VIEWER_REF = /^[0-9a-f]{24}$/;

function refresh(locale: AppLocale): void {
  revalidatePath(`/${locale}/swipe/my-flashes`);
}

/**
 * My Flashes as the composer needs them after an answer was lost: the id and the end of each. Null
 * when the API cannot be read (the composer then says it is not sure).
 */
export async function listMineAction(): Promise<{ id: string; expiresAt: string }[] | null> {
  try {
    return (await listMyFlashes()).map(({ id, expiresAt }) => ({ id, expiresAt }));
  } catch {
    return null;
  }
}

/**
 * The people the author has a match with, by name, for the composer's mention picker (the API's
 * list of matches: a blocked person is not in it). Read when the picker opens, never kept. Null
 * when the API cannot be read.
 */
export async function listMatchNamesAction(): Promise<string[] | null> {
  try {
    const names = (await listSwipeMatches()).map((match) => match.partner.nickname);
    return [...new Set(names)].sort((a, b) => a.localeCompare(b));
  } catch {
    return null;
  }
}

/**
 * Ends one of my Flashes (DELETE /swipe/flashes/:id). The API never turns this off, so it works
 * from a page loaded before the feature was closed.
 */
export async function deleteFlashAction(
  locale: AppLocale,
  id: string,
  _previous: FormState,
  _formData: FormData,
): Promise<FormState> {
  const safeLocale = cruisingLocaleOrDefault(locale);
  const t = await getTranslations({ locale: safeLocale, namespace: 'Swipe.flash.mine' });
  if (!UUID.test(id)) return { status: 'error', message: t('deleteError') };
  try {
    await deleteFlash(id);
  } catch {
    return { status: 'error', message: t('deleteError') };
  }
  refresh(safeLocale);
  return { status: 'success', message: t('deleted') };
}

/** Blocks a person of the list of my Flash, in the three apps (POST /swipe/people/block). */
export async function blockViewerAction(
  locale: AppLocale,
  flashId: string,
  viewerRef: string,
  _previous: FormState,
  _formData: FormData,
): Promise<FormState> {
  const safeLocale = cruisingLocaleOrDefault(locale);
  const t = await getTranslations({ locale: safeLocale, namespace: 'Swipe.flash.viewers' });
  if (!UUID.test(flashId) || !VIEWER_REF.test(viewerRef)) {
    return { status: 'error', message: t('blockError') };
  }
  try {
    await blockFlashViewer(flashId, viewerRef);
  } catch {
    return { status: 'error', message: t('blockError') };
  }
  refresh(safeLocale);
  return { status: 'success' };
}
