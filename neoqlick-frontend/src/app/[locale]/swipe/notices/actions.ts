'use server';

import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { cruisingLocaleOrDefault } from '@/i18n/locale';
import type { AppLocale } from '@/i18n/routing';
import { isApiError } from '@/lib/api/errors';
import { submitSwipeAppeal } from '@/lib/api/swipe-social';
import { formText, formValues, type FormState } from '@/lib/forms';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Submits an appeal against a DSA moderation notice (`POST /swipe/appeals`).
 * Works while suspended or on old terms, and without JavaScript.
 */
export async function submitAppealAction(
  locale: AppLocale,
  noticeId: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const safeLocale = cruisingLocaleOrDefault(locale);
  const t = await getTranslations({ locale: safeLocale, namespace: 'Swipe.notices' });
  const values = formValues(formData, []);
  const message = formText(formData, 'message').trim();

  if (!UUID.test(noticeId)) return { status: 'error', message: t('appealError'), values };
  if (message.length < 10) {
    return { status: 'error', fieldErrors: { message: t('appealTooShort') }, values };
  }
  if (message.length > 2000) {
    return { status: 'error', fieldErrors: { message: t('appealTooLong') }, values };
  }

  try {
    await submitSwipeAppeal(noticeId, message);
  } catch (error) {
    if (isApiError(error) && error.status === 409) {
      return { status: 'error', message: t('appealConflict'), values };
    }
    if (isApiError(error) && error.status === 429) {
      return { status: 'error', message: t('appealTooMany'), values };
    }
    return { status: 'error', message: t('appealError'), values };
  }

  revalidatePath(`/${safeLocale}/swipe/notices`);
  return { status: 'success', message: t('appealSent') };
}
