'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import type { AppLocale } from '@/i18n/routing';
import { birthDateRefusal, isAppLocale } from '@/lib/account-profile';
import { updateAccountProfile, updateMe, type AccountGender } from '@/lib/api/auth';
import { isCountry } from '@/lib/videochat-options';
import { sharedChange } from '@/lib/shared-profile';
import { birthDateSchema } from '@/lib/schemas/auth';
import { patchSwipeProfile, SWIPE_GENDERS } from '@/lib/api/swipe';
import { setCruisingVisits } from '@/lib/api/cruising-notifications';
import { updateCruisingProfile } from '@/lib/api/cruising';
import { isApiError, isNowActive } from '@/lib/api/errors';
import {
  getNotificationPreferences,
  patchNotificationPreferences,
  removePushDevice,
} from '@/lib/api/notifications';
import { API_APPS, isKnownKind, kindPushes } from '@/lib/notifications';
import { deviceIdSchema, kindsInputSchema, settingsInputSchema } from '@/lib/notifications-input';
import { formBoolean, formString, formValues, type FormState } from '@/lib/forms';
import { z } from 'zod';

/**
 * The account site's own actions: the account's language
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
 * The profile the three apps share: gender and country, and a corrected date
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

/**
 * The account's language, one of the seven: it decides the language of push links and app pages in
 * every app. Emails go out in English or Spanish whatever it is (the API maps it). Anything that
 * is not one of the seven is refused, never saved as another language.
 */
export async function languageAction(
  locale: AppLocale,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const value = formData.get('locale');
  if (!isAppLocale(value)) {
    const tc = await getTranslations({ locale, namespace: 'Common' });
    return { status: 'error', message: tc('genericError') };
  }
  return done(locale, () => updateMe({ locale: value }));
}

/** Cruising: alerts by email, favourites by email, showing my visits. */
export async function cruisingNotificationsAction(
  locale: AppLocale,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  return done(locale, async () => {
    // The push for the favourites' kinds is a per-kind switch of the centre (below), not here.
    await updateCruisingProfile({
      emailAlerts: formBoolean(formData, 'emailAlerts'),
      favoriteEmails: formBoolean(formData, 'favoriteEmails'),
    });
    // Only when the form showed the switch: a read that failed must not be written back as "off".
    if (formData.has('showVisitsShown')) {
      await setCruisingVisits(formBoolean(formData, 'showVisits'));
    }
  });
}

/**
 * Swipe's emails: only `emailAlerts` is sent (PATCH), so this form can never rewrite or wipe the
 * rest of the profile. An API without PATCH says the generic error: the profile is never sent
 * whole instead.
 */
export async function swipeNotificationsAction(
  locale: AppLocale,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  return done(locale, () =>
    patchSwipeProfile({ emailAlerts: formBoolean(formData, 'emailAlerts') }),
  );
}

/** Every Server Action below answers for the notification centre's settings of the account. */
const appSchema = z.enum(API_APPS);

/**
 * Quiet hours and the daily limit (`PATCH /notifications/preferences`). The browser's own IANA
 * zone comes with the form (never the IP or a position); turning quiet hours on needs it, and the
 * API says so with a 400 when it is missing.
 */
export async function notificationSettingsAction(
  locale: AppLocale,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const t = await getTranslations({ locale, namespace: 'Notifications.settings' });
  const parsed = settingsInputSchema.safeParse({
    quietEnabled: formBoolean(formData, 'quietEnabled'),
    quietFrom: formString(formData, 'quietFrom'),
    quietTo: formString(formData, 'quietTo'),
    dailyLimit: formString(formData, 'dailyLimit'),
    timeZone: formString(formData, 'timeZone') || undefined,
  });
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const field = String(issue.path[0] ?? '');
      if (field === 'dailyLimit') fieldErrors.dailyLimit = t('limitInvalid');
      else if (field === 'quietFrom' || field === 'quietTo') fieldErrors[field] = t('timeInvalid');
    }
    if (Object.keys(fieldErrors).length === 0) return { status: 'error', message: t('error') };
    return { status: 'error', fieldErrors };
  }
  try {
    await patchNotificationPreferences({ settings: parsed.data });
  } catch (error) {
    if (isApiError(error) && error.status === 401) redirect(`/${locale}/login`);
    if (isApiError(error) && error.status === 400 && parsed.data.quietEnabled) {
      return { status: 'error', message: t('needsZone') };
    }
    return { status: 'error', message: t('error') };
  }
  revalidatePath(`/${locale}`, 'layout');
  return { status: 'success', message: t('saved') };
}

/**
 * The centre and push switches of one app's kinds. A mandatory kind's centre switch is shown on
 * and disabled, so it is not in the form: the server's own list says which kinds are mandatory and
 * which never push, and only what the person may change is sent.
 */
export async function notificationKindsAction(
  locale: AppLocale,
  app: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const t = await getTranslations({ locale, namespace: 'Notifications.settings' });
  const which = appSchema.safeParse(app);
  if (!which.success) return { status: 'error', message: t('error') };
  try {
    const current = await getNotificationPreferences();
    const kinds = current.kinds
      // Only the kinds the page shows: one this website does not know yet has no switch in the
      // form, and its absence must not be read as "off".
      .filter((kind) => kind.app === which.data && isKnownKind(kind.app, kind.kind))
      .map((kind) => ({
        app: kind.app,
        kind: kind.kind,
        ...(kind.mandatory ? {} : { centre: formBoolean(formData, `centre:${kind.kind}`) }),
        ...(kindPushes(kind.app, kind.kind)
          ? { push: formBoolean(formData, `push:${kind.kind}`) }
          : {}),
      }));
    const checked = kindsInputSchema.safeParse(kinds);
    if (!checked.success) return { status: 'error', message: t('error') };
    await patchNotificationPreferences({ kinds: checked.data });
  } catch (error) {
    if (isApiError(error) && error.status === 401) redirect(`/${locale}/login`);
    return { status: 'error', message: t('error') };
  }
  revalidatePath(`/${locale}`, 'layout');
  return { status: 'success', message: t('saved') };
}

/**
 * The account's notification page, saved with one button: the form names each part's fields
 * `part/field` and lists the parts it carries (`part`: `settings`, `kinds:CRUISING`,
 * `cruising`, `swipe`…), and each part goes through the action that always saved it (the same
 * API calls, the same parsing). The quiet hours and the limit go first: if they are refused,
 * nothing was written. The first part the API refuses stops the rest and says so; what was saved
 * before it stays saved, and the page shows what the server holds.
 */
export async function accountNotificationsAction(
  locale: AppLocale,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const t = await getTranslations({ locale, namespace: 'Notifications.settings' });
  const parts = formData.getAll('part').filter((part): part is string => typeof part === 'string');
  const sub = (name: string) => {
    const own = new FormData();
    for (const [key, value] of formData.entries()) {
      if (typeof value === 'string' && key.startsWith(`${name}/`)) {
        own.append(key.slice(name.length + 1), value);
      }
    }
    return own;
  };
  const values = formValues(formData);
  const order = ['settings', ...API_APPS.map((app) => `kinds:${app}`), 'cruising', 'swipe'];
  for (const part of order.filter((name) => parts.includes(name))) {
    let state: FormState;
    if (part === 'settings') state = await notificationSettingsAction(locale, idle, sub(part));
    else if (part === 'cruising')
      state = await cruisingNotificationsAction(locale, idle, sub(part));
    else if (part === 'swipe') state = await swipeNotificationsAction(locale, idle, sub(part));
    else
      state = await notificationKindsAction(locale, part.slice('kinds:'.length), idle, sub(part));
    if (state.status !== 'success') {
      const fieldErrors = Object.fromEntries(
        Object.entries(state.fieldErrors ?? {}).map(([key, message]) => [
          `${part}/${key}`,
          message,
        ]),
      );
      return { ...state, fieldErrors, values };
    }
  }
  revalidatePath(`/${locale}`, 'layout');
  return { status: 'success', message: t('saved') };
}

const idle: FormState = { status: 'idle' };

/**
 * Turns an app's push off for the account (`PATCH /notifications/preferences`, `apps`): its
 * devices are deleted and no kind choice changes. Turning it on is done on the app's own host.
 */
export async function appPushOffAction(
  locale: AppLocale,
  app: string,
  _previous: FormState,
  _formData: FormData,
): Promise<FormState> {
  const t = await getTranslations({ locale, namespace: 'Notifications.settings' });
  const which = appSchema.safeParse(app);
  if (!which.success) return { status: 'error', message: t('error') };
  return settle(locale, t('pushOffDone'), t('error'), () =>
    patchNotificationPreferences({ apps: { [which.data]: { pushOn: false } } }),
  );
}

/** Removes one device (`DELETE /notifications/push/:id`); the website never adds it back. */
export async function removeDeviceAction(
  locale: AppLocale,
  id: string,
  _previous: FormState,
  _formData: FormData,
): Promise<FormState> {
  const t = await getTranslations({ locale, namespace: 'Notifications.settings' });
  const parsed = deviceIdSchema.safeParse(id);
  if (!parsed.success) return { status: 'error', message: t('error') };
  return settle(locale, t('removed'), t('error'), () => removePushDevice(parsed.data));
}

async function settle(
  locale: AppLocale,
  success: string,
  failure: string,
  work: () => Promise<unknown>,
): Promise<FormState> {
  try {
    await work();
  } catch (error) {
    if (isApiError(error) && error.status === 401) redirect(`/${locale}/login`);
    return { status: 'error', message: failure };
  }
  revalidatePath(`/${locale}`, 'layout');
  return { status: 'success', message: success };
}
