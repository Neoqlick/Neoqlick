'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import type { AppLocale } from '@/i18n/routing';
import { failedState, invalidState, savedState, unconfirmedDelete } from '@/lib/actions';
import { adminCreateUser, adminDeleteUser, adminGetUser, adminUpdateUser } from '@/lib/api/users';
import { formBoolean, formString, type FormState } from '@/lib/forms';
import { passwordResetSchema, userCreateSchema, userUpdateSchema } from '@/lib/schemas/admin';

/** Never echo a submitted password back into the form. */
function withoutPassword(state: FormState): FormState {
  if (!state.values) return state;
  const { password: _password, ...values } = state.values;
  return { ...state, values };
}

export async function createUserAction(
  locale: AppLocale,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const parsed = userCreateSchema.safeParse({
    name: formString(formData, 'name'),
    email: formString(formData, 'email'),
    role: formString(formData, 'role'),
    password: formData.get('password') ?? '',
    locale: formString(formData, 'locale'),
  });
  if (!parsed.success) return withoutPassword(await invalidState(parsed.error, locale, formData));

  try {
    await adminCreateUser(parsed.data);
  } catch (error) {
    return withoutPassword(await failedState(error, locale, formData));
  }

  revalidatePath(`/${locale}/admin`, 'layout');
  redirect(`/${locale}/admin/users`);
}

export async function updateUserAction(
  locale: AppLocale,
  id: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const parsed = userUpdateSchema.safeParse({
    birthYear: formString(formData, 'birthYear'),
    name: formString(formData, 'name'),
    role: formString(formData, 'role'),
    isActive: formBoolean(formData, 'isActive'),
    locale: formString(formData, 'locale'),
  });
  if (!parsed.success) return invalidState(parsed.error, locale, formData);

  try {
    // The year goes only when it changed: every change is logged (architecture 5.5).
    const { birthYear, ...rest } = parsed.data;
    const changed =
      birthYear !== undefined && String(birthYear) !== formString(formData, 'birthYearWas');
    await adminUpdateUser(id, changed ? { ...rest, birthYear } : rest);
  } catch (error) {
    return failedState(error, locale, formData);
  }

  revalidatePath(`/${locale}/admin`, 'layout');
  return savedState(locale);
}

export async function resetPasswordAction(
  locale: AppLocale,
  id: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const parsed = passwordResetSchema.safeParse({ password: formData.get('password') ?? '' });
  if (!parsed.success) return withoutPassword(await invalidState(parsed.error, locale, formData));

  try {
    await adminUpdateUser(id, parsed.data);
  } catch (error) {
    return failedState(error, locale, formData);
  }

  const t = await getTranslations({ locale, namespace: 'Admin.users' });
  return { status: 'success', message: t('passwordReset') };
}

/** Deletes the account after its email was typed. */
export async function deleteUserAction(
  locale: AppLocale,
  id: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const user = await adminGetUser(id);
  if (!user) redirect(`/${locale}/admin/users`);
  const unconfirmed = await unconfirmedDelete(locale, formData, user.email);
  if (unconfirmed) return unconfirmed;
  try {
    await adminDeleteUser(id);
  } catch (error) {
    return failedState(error, locale, formData);
  }
  revalidatePath(`/${locale}/admin`, 'layout');
  redirect(`/${locale}/admin/users`);
}
