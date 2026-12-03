import 'server-only';
import { getTranslations } from 'next-intl/server';
import { z } from 'zod';
import type { AppLocale } from '@/i18n/routing';
import type { FormState } from '@/lib/forms';

export type Decision<T extends string> = { ok: true; value: T } | { ok: false; state: FormState };

/** An error state with a message of `Admin.errors` (a key, never English text in the action). */
export async function adminError(
  locale: AppLocale,
  key: 'unknownDecision' | 'invalidInput',
): Promise<FormState> {
  const t = await getTranslations({ locale, namespace: 'Admin.errors' });
  return { status: 'error', message: t(key) };
}

/**
 * The decision a moderator's form sent, checked against exactly the values its buttons have. An
 * unknown (or missing) value is refused with a translated error and nothing is done: a forged or
 * stale form can never fall through to the default action of the function.
 */
export async function decisionOf<const T extends readonly [string, ...string[]]>(
  locale: AppLocale,
  formData: FormData,
  allowed: T,
  name = 'decision',
): Promise<Decision<T[number]>> {
  const parsed = z.enum(allowed).safeParse(formData.get(name));
  if (parsed.success) return { ok: true, value: parsed.data };
  return { ok: false, state: await adminError(locale, 'unknownDecision') };
}
