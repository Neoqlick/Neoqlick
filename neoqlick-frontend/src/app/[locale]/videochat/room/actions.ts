'use server';

import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { cruisingLocaleOrDefault } from '@/i18n/locale';
import { entryRefusal } from '@/lib/adult-entry';
import { isAccountIncomplete, isApiError } from '@/lib/api/errors';
import { redirectToCompletion } from '@/lib/account-complete';
import {
  appealVideochatSuspension,
  createVideochatTicket,
  onboardVideochat,
  type VideochatTicket,
} from '@/lib/api/videochat';
import type { FormState } from '@/lib/forms';
import { VIDEOCHAT_TERMS_VERSION } from '@/lib/videochat-terms';

/** Confirms the rules and the consent (PUT /videochat/me); the page then shows the room. */
export async function onboardAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const locale = cruisingLocaleOrDefault(formData.get('locale'));
  const t = await getTranslations({ locale, namespace: 'Videochat.onboarding' });
  const termsVersion = String(formData.get('termsVersion') ?? '');

  if (formData.get('acceptTerms') !== 'on') {
    return { status: 'error', fieldErrors: { acceptTerms: t('mustAccept') } };
  }
  if (formData.get('consentSpecialData') !== 'on') {
    return { status: 'error', fieldErrors: { consentSpecialData: t('mustConsent') } };
  }
  // A page loaded before the rules changed shows the old ones: it cannot accept the new.
  if (termsVersion !== VIDEOCHAT_TERMS_VERSION) {
    return { status: 'error', message: t('rulesChanged') };
  }
  try {
    await onboardVideochat({ acceptTerms: true, consentSpecialData: true, termsVersion });
  } catch (error) {
    // No age or no username yet: the account's completion page, then back here.
    if (isAccountIncomplete(error)) redirectToCompletion(locale, 'videochat');
    const status = isApiError(error) ? error.status : 0;
    if (status === 403) return { status: 'error', message: entryRefusal(error, t) };
    // The API still has the other version (a deploy in between): nothing for the person to read.
    if (status === 409) return { status: 'error', message: t('tryAgain') };
    return { status: 'error', message: t('error') };
  }
  revalidatePath(`/${locale}/videochat/room`);
  return { status: 'success' };
}

export type TicketResult =
  | { ok: true; ticket: VideochatTicket }
  | { ok: false; reason: 'suspended' | 'signed-out' | 'unavailable' | 'error' };

/** A single-use ticket for the signaling WebSocket, asked for server-side (BFF). */
export async function ticketAction(): Promise<TicketResult> {
  try {
    return { ok: true, ticket: await createVideochatTicket() };
  } catch (error) {
    const status = isApiError(error) ? error.status : 0;
    // Signed out, or the rules changed while the room was open (HTTP 409): the page, loaded again, shows
    // the sign-in or the rules. "Try again" would never work.
    if (status === 401 || status === 409) return { ok: false, reason: 'signed-out' };
    if (status === 403) return { ok: false, reason: 'suspended' };
    // Production without a relay (VIDEOCHAT_UNAVAILABLE): retrying would not help right now.
    if (status === 503 && isApiError(error) && error.code === 'VIDEOCHAT_UNAVAILABLE') {
      return { ok: false, reason: 'unavailable' };
    }
    return { ok: false, reason: 'error' };
  }
}

/** A suspended person asks the team to lift it (POST /videochat/appeal), once per suspension. */
export async function appealAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const locale = cruisingLocaleOrDefault(formData.get('locale'));
  const t = await getTranslations({ locale, namespace: 'Videochat.suspended' });
  const message = String(formData.get('message') ?? '').trim();
  const values = { message };
  if (message.length < 10 || message.length > 2000) {
    return { status: 'error', fieldErrors: { message: t('appealLength') }, values };
  }
  try {
    await appealVideochatSuspension(message);
  } catch (error) {
    const status = isApiError(error) ? error.status : 0;
    if (status === 409) return { status: 'error', message: t('appealTaken'), values };
    return { status: 'error', message: t('appealError'), values };
  }
  revalidatePath(`/${locale}/videochat/room`);
  return { status: 'success', message: t('appealSent') };
}
