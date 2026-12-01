'use server';

import type { z } from 'zod';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { cruisingLocaleOrDefault } from '@/i18n/locale';
import { completionDestination, completionTarget } from '@/lib/account-complete';
import { accountUrl } from '@/lib/account-links';
import { birthDateRefusal, isAlreadySet, usernameRefusal } from '@/lib/account-profile';
import { completeAccount, getAccountProfile } from '@/lib/api/auth';
import { isApiError, isNowActive } from '@/lib/api/errors';
import { formString, isValidationKey, type FormState } from '@/lib/forms';
import { birthDateSchema, usernameSchema } from '@/lib/schemas/auth';

/** The first problem of a field's schema, in the person's language. */
function first(error: z.ZodError, tv: (key: never) => string): string {
  const message = error.issues[0]?.message ?? '';
  return isValidationKey(message) ? tv(message as never) : message;
}

/**
 * The completion page (architecture 5.5): saves the age and/or the username an account lacks
 * (PUT /auth/me/completion), then goes back to where the person came from: the single sign-on step
 * it interrupted (`next`) or the app it came from (`app`), else the account's overview.
 */
export async function completeAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const locale = cruisingLocaleOrDefault(formData.get('locale'));
  const values: Record<string, string> = {};
  const input: { birthDate?: string; username?: string } = {};
  const errors: Record<string, string> = {};
  const tv = await getTranslations({ locale, namespace: 'Validation' });

  // The form only has the fields the account lacks.
  if (formData.has('birthDate')) {
    values.birthDate = formString(formData, 'birthDate');
    const parsed = birthDateSchema.safeParse(values.birthDate);
    if (parsed.success) input.birthDate = parsed.data;
    else errors.birthDate = first(parsed.error, tv);
  }
  if (formData.has('username')) {
    values.username = formString(formData, 'username');
    const parsed = usernameSchema.safeParse(values.username);
    if (parsed.success) input.username = parsed.data;
    else errors.username = first(parsed.error, tv);
  }
  if (Object.keys(errors).length > 0) return { status: 'error', fieldErrors: errors, values };

  const t = await getTranslations({ locale, namespace: 'AccountSite.complete' });
  try {
    await completeAccount(input);
  } catch (error) {
    if (isApiError(error) && error.status === 401) redirect(`/${locale}/login`);
    if (isNowActive(error)) {
      const tp = await getTranslations({ locale, namespace: 'AccountSite.profile' });
      return { status: 'error', message: tp('nowActive'), values };
    }
    const birth = birthDateRefusal(error);
    if (birth) {
      return {
        status: 'error',
        fieldErrors: { birthDate: birth === 'underage' ? tv('adult') : tv('birthDate') },
        values,
      };
    }
    // A value that was already set (another tab finished it, `ALREADY_SET`) is not an error: go on
    // when nothing is missing, else reload the page, which then asks only for what is.
    if (isAlreadySet(error)) {
      const profile = await getAccountProfile().catch(() => null);
      if (profile && profile.missing.length === 0) return finish(locale, formData);
      redirect(accountUrl(locale, `/complete${backQuery(formData)}`));
    }
    const name = usernameRefusal(error);
    if (name) {
      const tr = await getTranslations({ locale, namespace: 'Register' });
      return {
        status: 'error',
        fieldErrors: { username: name === 'taken' ? tr('usernameTaken') : tr('usernameReserved') },
        values,
      };
    }
    return { status: 'error', message: t('error'), values };
  }
  return finish(locale, formData);
}

/** The page's own query (`?app=…&next=…`), to come back to it. */
function backQuery(formData: FormData): string {
  const query = new URLSearchParams();
  for (const key of ['app', 'next']) {
    const value = formData.get(key);
    if (typeof value === 'string' && value) query.set(key, value);
  }
  return query.size > 0 ? `?${query}` : '';
}

/** Goes back to where the person came from. */
function finish(locale: string, formData: FormData): never {
  revalidatePath(`/${locale}`, 'layout');
  const target = completionTarget(locale, formData.get('app'), formData.get('next'));
  redirect(completionDestination(locale, target));
}
