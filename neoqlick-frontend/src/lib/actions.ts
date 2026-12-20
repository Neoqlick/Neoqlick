import 'server-only';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import type { z } from 'zod';
import type { AppLocale } from '@/i18n/routing';
import { BREACHED_PASSWORD, isApiError } from '@/lib/api/errors';
import { formBoolean, formValues, zodFieldErrors, type FormState } from '@/lib/forms';

/** Helpers shared by the portal/admin Server Actions. */

/** The API's code for lifting a reported possible-minor suspension without the confirmation. */
export const AUTHORITY_HOLD_CODE = 'AUTHORITY_HOLD_CONFIRMATION_REQUIRED';

/** Form state for a failed local (Zod) validation: translated field errors plus the echoed input. */
export async function invalidState(
  error: z.ZodError,
  locale: AppLocale,
  formData: FormData,
): Promise<FormState> {
  const tv = await getTranslations({ locale, namespace: 'Validation' });
  return {
    status: 'error',
    fieldErrors: zodFieldErrors(error, (key) => tv(key)),
    values: formValues(formData),
  };
}

/**
 * Form state for a failed API call. An expired session goes back to the login page; 4xx problems
 * show the API's own detail and field errors (`mapPath` renames API paths to input names).
 */
export async function failedState(
  error: unknown,
  locale: AppLocale,
  formData: FormData,
  mapPath: (path: string) => string = (path) => path,
): Promise<FormState> {
  if (isApiError(error) && error.status === 401) redirect(`/${locale}/login`);

  const tc = await getTranslations({ locale, namespace: 'Common' });
  const values = formValues(formData, ['password']);
  if (!isApiError(error) || error.status >= 500) {
    return { status: 'error', message: tc('genericError'), values };
  }
  // A suspension lifted from an app's own screen (or an accepted appeal) of a possible-minor case
  // that was reported to the authorities: nothing changed, the lift is made from the Adult page.
  if (error.status === 400 && error.code === AUTHORITY_HOLD_CODE) {
    const ta = await getTranslations({ locale, namespace: 'Admin.errors' });
    return { status: 'error', message: ta('authorityHold'), values };
  }
  // A new password found in a data breach is said in the user's language.
  const tv = await getTranslations({ locale, namespace: 'Validation' });
  return {
    status: 'error',
    message: error.detail ?? error.title,
    fieldErrors: Object.fromEntries(
      Object.entries(error.fieldErrors).map(([path, message]) => [
        mapPath(path),
        message === BREACHED_PASSWORD ? tv('breachedPassword') : message,
      ]),
    ),
    values,
  };
}

/** Form state asking to tick the delete confirmation, or null when it is ticked. */
/** `expected`: the text DeleteForm's `confirmText` asked to type (case and spaces ignored). */
export async function unconfirmedDelete(
  locale: AppLocale,
  formData: FormData,
  expected?: string,
): Promise<FormState | null> {
  if (
    expected === undefined ? formBoolean(formData, 'confirm') : typed(formData) === norm(expected)
  )
    return null;
  const tv = await getTranslations({ locale, namespace: 'Validation' });
  return {
    status: 'error',
    fieldErrors: { confirm: expected === undefined ? tv('required') : tv('confirmMismatch') },
  };
}

const norm = (value: string) => value.trim().toLowerCase();
const typed = (formData: FormData) => {
  const value = formData.get('confirm');
  return typeof value === 'string' ? norm(value) : '';
};

export async function savedState(locale: AppLocale): Promise<FormState> {
  const tc = await getTranslations({ locale, namespace: 'Common' });
  return { status: 'success', message: tc('saved') };
}

/** Public pages cache API content for 5 minutes; drop it after an admin changes that content. */
export function revalidateSite() {
  revalidatePath('/', 'layout');
}
