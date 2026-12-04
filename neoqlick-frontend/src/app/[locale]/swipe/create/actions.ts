'use server';

import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { localeOrDefault } from '@/i18n/locale';
import type { AppLocale } from '@/i18n/routing';
import { redirectToCompletion } from '@/lib/account-complete';
import { isApiError } from '@/lib/api/errors';
import { blockFlashViewer, deleteFlash, publishFlash } from '@/lib/api/swipe-social';
import { formValues, type FormState } from '@/lib/forms';
import { FLASH_AUDIENCES, FLASH_MODES, publishRefusal } from '@/lib/swipe-flash';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VIEWER_REF = /^[0-9a-f]{24}$/;
/** The browser shrinks the photo before sending it; anything bigger did not come from our page. */
const MAX_FILE_BYTES = 5 * 1024 * 1024;

function refresh(locale: AppLocale): void {
  revalidatePath(`/${locale}/swipe/create`);
}

/**
 * Publishes a Flash (POST /swipe/flashes) from the form. It also runs without JavaScript: the
 * checks are repeated here, and what the person chose comes back on a refusal (the photo cannot).
 * Each refusal of the API has its own text; a 409 for an account without username or age takes the
 * person to complete it.
 */
export async function publishFlashAction(
  locale: AppLocale,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const safeLocale = localeOrDefault(locale);
  const t = await getTranslations({ locale: safeLocale, namespace: 'Swipe.flash.errors' });
  const values = formValues(formData, ['locale', 'crop']);
  const file = formData.get('file');
  const mode = FLASH_MODES.find((one) => one === formData.get('viewMode'));
  const audience = FLASH_AUDIENCES.find((one) => one === formData.get('audience'));

  // The 3:4 crop the person chose (JSON, fractions of the photo): the API checks and applies it.
  const chosen = formData.get('crop');
  const crop =
    typeof chosen === 'string' && chosen.length > 0 && chosen.length <= 200 ? chosen : undefined;

  const fieldErrors: Record<string, string> = {};
  if (!(file instanceof File) || file.size === 0) fieldErrors.file = t('noFile');
  else if (file.size > MAX_FILE_BYTES) fieldErrors.file = t('tooBig');
  if (formData.get('consent') !== 'on') fieldErrors.consent = t('mustConsent');
  if (formData.get('ackScreenshots') !== 'on') fieldErrors.ackScreenshots = t('mustAcknowledge');
  if (!mode) fieldErrors.viewMode = t('chooseOne');
  if (!audience) fieldErrors.audience = t('chooseOne');
  if (Object.keys(fieldErrors).length > 0) return { status: 'error', fieldErrors, values };

  try {
    await publishFlash(file as File, { viewMode: mode!, audience: audience! }, crop);
  } catch (error) {
    const refusal = isApiError(error)
      ? publishRefusal(error.status, error.detail, error.code)
      : publishRefusal(0, undefined, undefined);
    if (refusal === 'accountIncomplete') redirectToCompletion(safeLocale, 'swipe');
    return { status: 'error', message: t(refusal), values };
  }
  refresh(safeLocale);
  const done = await getTranslations({ locale: safeLocale, namespace: 'Swipe.flash.form' });
  return { status: 'success', message: done('published') };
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
  const safeLocale = localeOrDefault(locale);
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
  const safeLocale = localeOrDefault(locale);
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
