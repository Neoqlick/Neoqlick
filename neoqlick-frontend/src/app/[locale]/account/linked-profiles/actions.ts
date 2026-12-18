'use server';

import { redirect } from 'next/navigation';
import type { AppLocale } from '@/i18n/routing';
import { accountUrl } from '@/lib/account-links';
import { setAdultLink } from '@/lib/api/adult';
import { isApiError } from '@/lib/api/errors';
import { formBoolean, formString } from '@/lib/forms';
import { linkFormSchema, linkResultFor, type LinkResult } from '@/lib/linked-profiles';

/** What the API said to a switch, as the one word the page is shown again with. */
async function apply(formData: FormData): Promise<LinkResult | 'signIn'> {
  // An unticked box is absent from the form: that is "off".
  const parsed = linkFormSchema.safeParse({
    app: formString(formData, 'app'),
    enabled: formBoolean(formData, 'enabled'),
    textVersion: formString(formData, 'textVersion'),
  });
  if (!parsed.success) return 'error';
  try {
    await setAdultLink(parsed.data.app, parsed.data);
  } catch (error) {
    if (isApiError(error) && error.status === 401) return 'signIn';
    return linkResultFor(isApiError(error) ? error : null);
  }
  return 'saved';
}

/**
 * One "Also on" switch of the account page, turned on or off through the API (the browser never
 * calls it). It is a plain form posting a Server Action, so it works with JavaScript off: the page
 * is shown again with what happened in `?result=`, never anything about which app.
 *
 * Turning on sends the version of the text the person read, which came with the form: a page
 * loaded before the text changed is refused by the API (409), never recorded as consent to the
 * new text. Nothing about the choice is logged here.
 */
export async function linkedProfileAction(locale: AppLocale, formData: FormData): Promise<void> {
  const result = await apply(formData);
  if (result === 'signIn') redirect(`/${locale}/login`);
  redirect(accountUrl(locale, `/linked-profiles?result=${result}`));
}
