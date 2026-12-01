'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import type { AppLocale } from '@/i18n/routing';
import { birthDateRefusal } from '@/lib/account-profile';
import { updateAccountProfile, updateMe, type AccountGender } from '@/lib/api/auth';
import { isCountry } from '@/lib/videochat-options';
import { sharedChange } from '@/lib/shared-profile';
import { birthDateSchema } from '@/lib/schemas/auth';
import { SWIPE_GENDERS } from '@/lib/api/swipe';
import { setCruisingVisits } from '@/lib/api/cruising-notifications';
import { updateCruisingProfile } from '@/lib/api/cruising';
import { isApiError, isNowActive } from '@/lib/api/errors';
import { getSwipeStatus, saveSwipeProfile } from '@/lib/api/swipe';
import { setVideochatPeakAlerts } from '@/lib/api/videochat';
import { formBoolean, formString, type FormState } from '@/lib/forms';

/**
 * The account site's own actions (architecture 6.5): the language of the emails
 * and every app's optional emails and alerts, each through that app's own endpoint.
 */

async function done(locale: AppLocale, work: () => Promise<unknown>): Promise<FormState> {
  const tc = await getTranslations({ locale, namespace: 'Common' });
  try {
    await work();
  } catch (error) {
    if (isApiError(error) && error.status === 401) redirect(`/${locale}/login`);
    if (isNowActive(error)) return { status: 'error', message: await nowActiveMessage(locale) };
    return { status: 'error', message: tc('genericError') };
  }
  revalidatePath(`/${locale}`, 'layout');
  return { status: 'success', message: tc('saved') };
}

/** "Stop Now in Swipe first": what a 409 `NOW_ACTIVE` means to the person, in plain words. */
async function nowActiveMessage(locale: AppLocale): Promise<string> {
  const t = await getTranslations({ locale, namespace: 'AccountSite.profile' });
  return t('nowActive');
}

const isGender = (value: string) => SWIPE_GENDERS.some((gender) => gender === value);

/**
 * The profile the three apps share (architecture 5.5): gender and country, and a corrected date
 * of birth, sent only when filled in (the API keeps its year only).
 */
export async function sharedProfileAction(
  locale: AppLocale,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const tc = await getTranslations({ locale, namespace: 'Common' });
  const tv = await getTranslations({ locale, namespace: 'Validation' });
  // Each is sent only when the person changed it (a form that did not change it must not wipe it).
  const gender = sharedChange<AccountGender>(formData, 'gender', isGender);
  const country = sharedChange(formData, 'country', isCountry);
  const birthDate = formString(formData, 'birthDate');
  const values = {
    gender: formString(formData, 'gender'),
    country: formString(formData, 'country'),
    birthDate,
  };

  if (birthDate) {
    const parsed = birthDateSchema.safeParse(birthDate);
    if (!parsed.success) {
      const message = parsed.error.issues[0]?.message;
      return {
        status: 'error',
        fieldErrors: { birthDate: message === 'adult' ? tv('adult') : tv('birthDate') },
        values,
      };
    }
  }
  try {
    await updateAccountProfile({
      ...(gender !== undefined ? { gender } : {}),
      ...(country !== undefined ? { country } : {}),
      ...(birthDate ? { birthDate } : {}),
    });
  } catch (error) {
    if (isApiError(error) && error.status === 401) redirect(`/${locale}/login`);
    // 409 NOW_ACTIVE: gender, country and the year are locked while Now runs; what was typed stays.
    if (isNowActive(error)) {
      return { status: 'error', message: await nowActiveMessage(locale), values };
    }
    // 403: under 18, nothing was changed; 400 on the date: not a real date of birth.
    const refusal = birthDateRefusal(error);
    if (refusal) {
      return {
        status: 'error',
        fieldErrors: { birthDate: refusal === 'underage' ? tv('adult') : tv('birthDate') },
        values,
      };
    }
    return { status: 'error', message: tc('genericError'), values };
  }
  revalidatePath(`/${locale}`, 'layout');
  return { status: 'success', message: tc('saved') };
}

/** The language the platform writes to the person in (English or Spanish). */
export async function emailLanguageAction(
  locale: AppLocale,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const value = formData.get('emailLocale') === 'es' ? 'es' : 'en';
  return done(locale, () => updateMe({ locale: value }));
}

/** Cruising: alerts by email, favourites by email and notification, showing my visits. */
export async function cruisingNotificationsAction(
  locale: AppLocale,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  return done(locale, async () => {
    await updateCruisingProfile({
      emailAlerts: formBoolean(formData, 'emailAlerts'),
      favoriteAlerts: formBoolean(formData, 'favoriteAlerts'),
      favoriteEmails: formBoolean(formData, 'favoriteEmails'),
    });
    await setCruisingVisits(formBoolean(formData, 'showVisits'));
  });
}

/**
 * Swipe's emails: its profile is sent back as it is, with only `emailAlerts` changed. Gender and
 * country are the account's: they are not sent, so this form can never wipe them.
 */
export async function swipeNotificationsAction(
  locale: AppLocale,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  return done(locale, async () => {
    const { profile } = await getSwipeStatus();
    if (!profile) return;
    await saveSwipeProfile({
      seeking: profile.seeking,
      interests: profile.interests,
      bio: profile.bio,
      ageMin: profile.ageMin,
      ageMax: profile.ageMax,
      sameCountry: profile.sameCountry,
      emailAlerts: formBoolean(formData, 'emailAlerts'),
      blurPhotos: profile.blurPhotos,
    });
  });
}

/** The video chat's peak time alerts. */
export async function videochatNotificationsAction(
  locale: AppLocale,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  return done(locale, () => setVideochatPeakAlerts(formBoolean(formData, 'peakAlerts')));
}
