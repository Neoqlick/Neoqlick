import 'server-only';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import type { AppLocale } from '@/i18n/routing';
import type { AdultApp } from '@/lib/adult';
import { uploadAdultVerification, withdrawMyAdultVerification } from '@/lib/api/adult';
import { isApiError } from '@/lib/api/errors';
import { uploadErrorKey } from '@/lib/verification';

export type VerificationResult = { ok: true } | { ok: false; message: string };

/** The browser shrinks the photo first: anything bigger is not a phone photo. */
const MAX_BYTES = 5 * 1024 * 1024;

/**
 * Sends the verification photo from one of the three apps (POST /adult/verification?app=). The
 * tick is checked here too: a stale or forged form without it never reaches the API as consent.
 */
export async function sendVerification(
  locale: AppLocale,
  app: AdultApp,
  formData: FormData,
  home: string,
): Promise<VerificationResult> {
  const t = await getTranslations({ locale, namespace: 'Verification.errors' });
  const file = formData.get('file');
  if (!(file instanceof File) || file.size === 0) return { ok: false, message: t('noFile') };
  if (file.size > MAX_BYTES) return { ok: false, message: t('tooBig') };
  if (formData.get('consent') !== 'on') return { ok: false, message: t('consentMissing') };
  try {
    await uploadAdultVerification(app, file);
  } catch (error) {
    if (!isApiError(error)) return { ok: false, message: t('error') };
    return { ok: false, message: t(uploadErrorKey(error)) };
  }
  revalidatePath(home, 'layout');
  return { ok: true };
}

/** The member withdraws their verification (DELETE /adult/verification). */
export async function withdrawVerification(
  locale: AppLocale,
  home: string,
): Promise<VerificationResult> {
  try {
    await withdrawMyAdultVerification();
  } catch {
    const t = await getTranslations({ locale, namespace: 'Verification.errors' });
    return { ok: false, message: t('error') };
  }
  revalidatePath(home, 'layout');
  return { ok: true };
}
