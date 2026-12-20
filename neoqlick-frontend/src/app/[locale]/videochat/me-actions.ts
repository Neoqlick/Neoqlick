'use server';

import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { cruisingLocaleOrDefault } from '@/i18n/locale';
import type { AppLocale } from '@/i18n/routing';
import { unblockAdult } from '@/lib/api/adult';
import { sendVerification, withdrawVerification } from '@/lib/verification-send';
import { isApiError } from '@/lib/api/errors';
import {
  GENDERS,
  INTERESTS,
  MAX_INTERESTS,
  patchVideochatProfile,
  type Gender,
  type Interest,
  type VideochatProfilePatch,
} from '@/lib/api/videochat';
import { fieldErrorsFor } from '@/lib/field-errors';
import { formString, formValues, type FormState } from '@/lib/forms';
import { VIDEOCHAT_FIELD_TEXT } from '@/lib/videochat-me';
import { isLanguage } from '@/lib/videochat-options';

/** Everything under "My profile" (the home, its sections and the card they share). */
function refreshMe(locale: AppLocale): void {
  revalidatePath(`/${locale}/videochat/me`, 'layout');
}

/**
 * Saves one section of "My profile" (PATCH /videochat/profile): the form sends every field of its
 * own section and nothing of another's. What the person chose always comes back on a refusal, so
 * they fix it instead of choosing it again. An API from before the change has no PATCH (HTTP 404, 405):
 * it says to try again in a few minutes, and the whole profile is never sent with PUT instead.
 */
async function saveSection(
  locale: AppLocale,
  formData: FormData,
  body: VideochatProfilePatch,
  saved: 'saved' | 'savedRoom' = 'savedRoom',
): Promise<FormState> {
  const t = await getTranslations({ locale, namespace: 'Videochat.me.save' });
  const values = formValues(formData, ['locale']);
  try {
    await patchVideochatProfile(body);
  } catch (error) {
    const status = isApiError(error) ? error.status : 0;
    if (status === 404 || status === 405) {
      return { status: 'error', message: t('tryLater'), values };
    }
    if (isApiError(error) && status === 400) {
      const fieldErrors = fieldErrorsFor(VIDEOCHAT_FIELD_TEXT, error.fieldErrors, (key, count) =>
        t(`errors.${key}`, { max: count }),
      );
      if (Object.keys(fieldErrors).length > 0) return { status: 'error', fieldErrors, values };
    }
    // The name cannot be shown by an account without one; any other 409 is no field's.
    if (isApiError(error) && status === 409 && /no username/i.test(error.detail ?? '')) {
      return { status: 'error', fieldErrors: { showName: t('errors.showName') }, values };
    }
    return { status: 'error', message: t('error'), values };
  }
  refreshMe(locale);
  return { status: 'success', message: t(saved) };
}

/** Edit profile: the language and the interests (the two groups together). */
export async function profileSectionAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const locale = cruisingLocaleOrDefault(formData.get('locale'));
  const t = await getTranslations({ locale, namespace: 'Videochat.me.save' });
  const values = formValues(formData, ['locale']);
  const language = formString(formData, 'language');
  const interests = [
    ...new Set(
      formData
        .getAll('interests')
        .filter((value): value is Interest =>
          (INTERESTS as readonly FormDataEntryValue[]).includes(value),
        ),
    ),
  ];
  const fieldErrors: Record<string, string> = {};
  if (language && !isLanguage(language)) fieldErrors.language = t('errors.language');
  if (interests.length > MAX_INTERESTS) {
    fieldErrors.interests = t('errors.interests', { max: MAX_INTERESTS });
  }
  if (Object.keys(fieldErrors).length > 0) return { status: 'error', fieldErrors, values };
  return saveSection(locale, formData, { language: language || null, interests });
}

/** What I look for: who, "only my country" and "only my language". */
export async function searchSectionAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const locale = cruisingLocaleOrDefault(formData.get('locale'));
  const sent = formData.getAll('seeking');
  return saveSection(locale, formData, {
    seeking: GENDERS.filter((gender): gender is Gender => sent.includes(gender)),
    sameCountryOnly: formData.get('sameCountryOnly') === 'on',
    sameLanguageOnly: formData.get('sameLanguageOnly') === 'on',
  });
}

/** Privacy: whether the people I talk to see my username (the account's, never one typed here). */
export async function privacySectionAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const locale = cruisingLocaleOrDefault(formData.get('locale'));
  return saveSection(locale, formData, { showName: formData.get('showName') === 'on' });
}

/** Notifications: the peak time alerts (this device's push is its own switch). */
export async function notificationsSectionAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const locale = cruisingLocaleOrDefault(formData.get('locale'));
  return saveSection(
    locale,
    formData,
    { peakAlerts: formData.get('peakAlerts') === 'on' },
    'saved',
  );
}

/** Sends the verification photo (POST /adult/verification?app=VIDEOCHAT): one for the three 18+ apps. */
export async function sendVerificationAction(
  locale: AppLocale,
  formData: FormData,
): Promise<{ ok: true } | { ok: false; message: string }> {
  return sendVerification(locale, 'VIDEOCHAT', formData, `/${locale}/videochat/me`);
}

/** The member withdraws their verification (DELETE /adult/verification). */
export async function withdrawVerificationAction(
  locale: AppLocale,
): Promise<{ ok: true } | { ok: false; message: string }> {
  return withdrawVerification(locale, `/${locale}/videochat/me`);
}

/** Lifts a block in the three 18+ apps (DELETE /adult/blocks/:ref). */
export async function unblockAction(
  locale: AppLocale,
  ref: string,
  _previous: FormState,
  _formData: FormData,
): Promise<FormState> {
  const t = await getTranslations({ locale, namespace: 'Videochat.blocks' });
  if (!ref || ref.length > 200) return { status: 'error', message: t('error') };
  try {
    await unblockAdult(ref);
  } catch {
    return { status: 'error', message: t('error') };
  }
  refreshMe(locale);
  return { status: 'success', message: t('unblocked') };
}
