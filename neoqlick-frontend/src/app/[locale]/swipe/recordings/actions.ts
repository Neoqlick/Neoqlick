'use server';

import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { cruisingLocaleOrDefault } from '@/i18n/locale';
import { isApiError } from '@/lib/api/errors';
import { deleteLiveRecording } from '@/lib/api/swipe-recordings';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type DeleteRecordingResult = { ok: true } | { ok: false; message: string };

/**
 * Deletes one of the host's own recordings (`DELETE /swipe/live-recordings/:id`). The API answers
 * 404 to anyone else's, which is also "already gone": the list is then right as it is.
 */
export async function deleteRecordingAction(
  rawLocale: string,
  id: unknown,
): Promise<DeleteRecordingResult> {
  const locale = cruisingLocaleOrDefault(rawLocale);
  const t = await getTranslations({ locale, namespace: 'Swipe.recordings' });
  if (typeof id !== 'string' || !UUID.test(id)) return { ok: false, message: t('deleteError') };
  try {
    await deleteLiveRecording(id);
  } catch (error) {
    if (!(isApiError(error) && error.status === 404)) {
      return { ok: false, message: t('deleteError') };
    }
  }
  revalidatePath(`/${locale}/swipe/recordings`);
  return { ok: true };
}
