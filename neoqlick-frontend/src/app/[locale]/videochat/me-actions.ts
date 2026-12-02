'use server';

import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { localeOrDefault } from '@/i18n/locale';
import type { AppLocale } from '@/i18n/routing';
import { unblockAdult, uploadAdultVerification } from '@/lib/api/adult';
import { isApiError } from '@/lib/api/errors';
import {
  GENDERS,
  INTERESTS,
  MAX_INTERESTS,
  patchVideochatProfile,
  subscribeVideochatPush,
  unsubscribeVideochatPush,
  type Gender,
  type Interest,
  type PushSubscriptionInput,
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
  const locale = localeOrDefault(formData.get('locale'));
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
  const locale = localeOrDefault(formData.get('locale'));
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
  const locale = localeOrDefault(formData.get('locale'));
  return saveSection(locale, formData, { showName: formData.get('showName') === 'on' });
}

/** Notifications: the peak time alerts (this device's push is its own switch). */
export async function notificationsSectionAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const locale = localeOrDefault(formData.get('locale'));
  return saveSection(
    locale,
    formData,
    { peakAlerts: formData.get('peakAlerts') === 'on' },
    'saved',
  );
}

/** Stores this browser's push subscription (PUT /videochat/push). */
export async function pushSubscribeAction(input: PushSubscriptionInput): Promise<{ ok: boolean }> {
  try {
    await subscribeVideochatPush({
      endpoint: String(input.endpoint),
      keys: { p256dh: String(input.keys?.p256dh), auth: String(input.keys?.auth) },
      locale: input.locale === 'es' ? 'es' : 'en',
    });
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

/** Forgets this browser's push subscription (DELETE /videochat/push). */
export async function pushUnsubscribeAction(endpoint: string): Promise<{ ok: boolean }> {
  try {
    await unsubscribeVideochatPush(String(endpoint));
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

/** The photo is shrunk in the browser first: anything bigger is not a phone photo. */
const MAX_VERIFICATION_BYTES = 5 * 1024 * 1024;

/**
 * Sends the verification photo (the person with a paper showing their nickname, "Neoqlick" and
 * the date): one verification for the three 18+ apps (POST /adult/verification?app=VIDEOCHAT).
 */
export async function uploadVerificationAction(
  locale: AppLocale,
  formData: FormData,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const t = await getTranslations({ locale, namespace: 'Swipe.upload' });
  const file = formData.get('file');
  if (!(file instanceof File) || file.size === 0) return { ok: false, message: t('noFile') };
  if (file.size > MAX_VERIFICATION_BYTES) return { ok: false, message: t('tooBig') };
  if (formData.get('consent') !== 'on') return { ok: false, message: t('mustConsent') };
  try {
    await uploadAdultVerification('VIDEOCHAT', file);
  } catch (error) {
    const status = isApiError(error) ? error.status : 0;
    if (status === 400) return { ok: false, message: t('notImage') };
    if (status === 409 || status === 403) {
      const tv = await getTranslations({ locale, namespace: 'Videochat.verification.errors' });
      if (status === 403) return { ok: false, message: tv('notAllowed') };
      // A 409 is either the rules that changed since they were accepted or a photo already sent.
      const rules = isApiError(error) && /accept the rules/i.test(error.detail ?? '');
      return { ok: false, message: tv(rules ? 'rulesFirst' : 'conflict') };
    }
    if (status === 429) return { ok: false, message: t('tooManyToday') };
    return { ok: false, message: t('error') };
  }
  refreshMe(locale);
  return { ok: true };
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
