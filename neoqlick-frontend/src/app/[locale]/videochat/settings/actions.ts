'use server';

import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { localeOrDefault } from '@/i18n/locale';
import { unblockAdult, uploadAdultVerification } from '@/lib/api/adult';
import { isApiError } from '@/lib/api/errors';
import { getCurrentUser } from '@/lib/auth/session';
import {
  GENDERS,
  INTERESTS,
  MAX_INTERESTS,
  saveVideochatSettings,
  setVideochatPeakAlerts,
  subscribeVideochatPush,
  unsubscribeVideochatPush,
  type Gender,
  type Interest,
  type PushSubscriptionInput,
} from '@/lib/api/videochat';
import type { AppLocale } from '@/i18n/routing';
import type { FormState } from '@/lib/forms';
import { sharedChange } from '@/lib/shared-profile';
import { isCountry, isLanguage } from '@/lib/videochat-options';

function gender(value: FormDataEntryValue | null): Gender | null {
  return GENDERS.find((g) => g === value) ?? null;
}

/** Saves the public profile and filters (PUT /videochat/profile). */
export async function settingsAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const locale = localeOrDefault(formData.get('locale'));
  const t = await getTranslations({ locale, namespace: 'Videochat.settings' });
  // The name is the account's username (architecture 5.5); the form only hides or shows it.
  const nickname =
    formData.get('showName') === 'on' ? ((await getCurrentUser())?.username ?? '') : '';
  const country = String(formData.get('country') ?? '');
  const language = String(formData.get('language') ?? '');
  const genderChange = sharedChange<Gender>(formData, 'gender', (value) => gender(value) !== null);
  const countryChange = sharedChange(formData, 'country', isCountry);
  const seeking = formData
    .getAll('seeking')
    .map(gender)
    .filter((g): g is Gender => g !== null);
  const interests = [
    ...new Set(
      [...formData.getAll('interests'), ...formData.getAll('adultInterests')].filter(
        (value): value is Interest => (INTERESTS as readonly FormDataEntryValue[]).includes(value),
      ),
    ),
  ];
  const values: Record<string, string> = {
    interests: interests.join('\n'),
    adultInterests: interests.join('\n'),
    gender: String(formData.get('gender') ?? ''),
    seeking: seeking.join('\n'),
    country,
    language,
  };
  if (formData.get('showName') === 'on') values.showName = 'on';
  if (formData.get('sameCountryOnly') === 'on') values.sameCountryOnly = 'on';
  if (formData.get('sameLanguageOnly') === 'on') values.sameLanguageOnly = 'on';

  if (interests.length > MAX_INTERESTS) {
    return {
      status: 'error',
      fieldErrors: { interests: t('interestsTooMany', { max: MAX_INTERESTS }) },
      values,
    };
  }
  if (values.sameCountryOnly && !country) {
    return { status: 'error', fieldErrors: { country: t('countryNeeded') }, values };
  }
  if (values.sameLanguageOnly && !language) {
    return { status: 'error', fieldErrors: { language: t('languageNeeded') }, values };
  }

  try {
    await saveVideochatSettings({
      nickname: nickname || null,
      // Gender and country are the account's: sent only when changed here.
      ...(genderChange !== undefined ? { gender: genderChange } : {}),
      seeking,
      ...(countryChange !== undefined ? { country: countryChange } : {}),
      language: isLanguage(language) ? language : null,
      sameCountryOnly: Boolean(values.sameCountryOnly),
      sameLanguageOnly: Boolean(values.sameLanguageOnly),
      interests,
    });
  } catch {
    return { status: 'error', message: t('error'), values };
  }
  revalidatePath(`/${locale}/videochat/settings`);
  return { status: 'success', message: t('saved') };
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

/** "Also tell me at peak time" for the account (PUT /videochat/push/peak). */
export async function peakAlertsAction(on: boolean): Promise<{ ok: boolean }> {
  try {
    await setVideochatPeakAlerts(on === true);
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
      const tv = await getTranslations({ locale, namespace: 'Videochat.verification' });
      return { ok: false, message: status === 403 ? tv('notAllowed') : tv('nicknameFirst') };
    }
    if (status === 429) return { ok: false, message: t('tooManyToday') };
    return { ok: false, message: t('error') };
  }
  revalidatePath(`/${locale}/videochat/settings`);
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
  revalidatePath(`/${locale}/videochat/settings`);
  return { status: 'success', message: t('unblocked') };
}
