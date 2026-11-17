'use server';

import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { cruisingLocaleOrDefault } from '@/i18n/locale';
import type { AppLocale } from '@/i18n/routing';
import { acceptInvitation, confirmSignup, register } from '@/lib/api/auth';
import {
  isApiError,
  isBreachedPasswordError,
  isCaptchaError,
  isDisposableEmailError,
} from '@/lib/api/errors';
import type { AuthTokens } from '@/lib/api/types';
import { safeNextPath, setAuthCookies } from '@/lib/auth/session';
import { siteLocale } from '@/i18n/routing';
import { webappUrl } from '@/lib/webapp-seo';
import { WEBAPPS, type Webapp } from '@/lib/webapps';
import { homeAfterSignIn, requestWebapp } from '@/lib/webapp-request';
import { formString, zodFieldErrors, type FormState } from '@/lib/forms';
import { registerSchema } from '@/lib/schemas/auth';

/** What the form keeps after an error: never the passwords. */
function kept(formData: FormData) {
  return { name: formString(formData, 'name'), email: formString(formData, 'email') };
}

async function failure(locale: AppLocale, error: unknown, formData: FormData): Promise<FormState> {
  const t = await getTranslations({ locale, namespace: 'Register' });
  if (isCaptchaError(error))
    return { status: 'error', message: t('captcha'), values: kept(formData) };
  if (isBreachedPasswordError(error)) {
    const tv = await getTranslations({ locale, namespace: 'Validation' });
    return {
      status: 'error',
      fieldErrors: { password: tv('breachedPassword') },
      values: kept(formData),
    };
  }
  if (isDisposableEmailError(error)) {
    return {
      status: 'error',
      fieldErrors: { email: t('disposableEmail') },
      values: kept(formData),
    };
  }
  const status = isApiError(error) ? error.status : 0;
  const message =
    status === 400 ? t('invalidLink') : status === 429 ? t('rateLimited') : t('error');
  return { status: 'error', message, values: kept(formData) };
}

/**
 * The sign-up form. With an invitation (its token proves the email) the account is theirs and
 * they are signed in at once; otherwise the API emails the link that confirms it.
 */
export async function registerAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const locale = cruisingLocaleOrDefault(formData.get('locale'));
  const invitation = formString(formData, 'invitation');
  const parsed = registerSchema.safeParse({
    name: formString(formData, 'name'),
    email: formString(formData, 'email'),
    password: formData.get('password') ?? '',
    confirmPassword: formData.get('confirmPassword') ?? '',
    acceptPrivacy: formData.get('acceptPrivacy') === 'on',
  });
  if (!parsed.success) {
    const tv = await getTranslations({ locale, namespace: 'Validation' });
    return {
      status: 'error',
      fieldErrors: zodFieldErrors(parsed.error, (key) => tv(key)),
      values: kept(formData),
    };
  }
  const { name, email, password } = parsed.data;

  // Sign-up also needs the terms and the confirmation of being 18 or older.
  if (!invitation) {
    const adult = formData.get('confirmAdult') === 'on';
    const terms = formData.get('acceptTerms') === 'on';
    if (!adult || !terms) {
      const tv = await getTranslations({ locale, namespace: 'Validation' });
      return {
        status: 'error',
        fieldErrors: {
          ...(adult ? {} : { confirmAdult: tv('adult') }),
          ...(terms ? {} : { acceptTerms: tv('terms') }),
        },
        values: kept(formData),
      };
    }
  }

  if (invitation) {
    let tokens: AuthTokens;
    try {
      tokens = await acceptInvitation({
        token: invitation,
        name,
        password,
        locale,
        acceptPrivacy: true,
      });
    } catch (error) {
      return failure(locale, error, formData);
    }
    await setAuthCookies(tokens);
    redirect(
      safeNextPath(formData.get('next'), locale) ??
        (await homeAfterSignIn(locale, tokens.user.role)),
    );
  }

  try {
    await register({
      name,
      email,
      password,
      locale,
      acceptPrivacy: true,
      acceptTerms: true as const,
      website: formString(formData, 'website'),
      // From an app's host, or on the account host the app the sign-up started from.
      app: (await requestWebapp()) ?? formApp(formData),
      captcha: formString(formData, 'captcha') || undefined,
    });
  } catch (error) {
    return failure(locale, error, formData);
  }
  redirect(`/${locale}/register?sent=${encodeURIComponent(email)}`);
}

/** The app a form names (`app`), when it is one of ours. */
function formApp(formData: FormData): Webapp | undefined {
  const value = formString(formData, 'app');
  return WEBAPPS.find((app) => app === value);
}

/**
 * The button on the confirmation page: spends the emailed token and signs in. A sign-up that
 * started in an app goes on to it: its sign-in, which the account host's new session passes
 * through at once (single sign-on).
 */
export async function confirmSignupAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const locale = cruisingLocaleOrDefault(formData.get('locale'));
  let tokens: AuthTokens;
  try {
    tokens = await confirmSignup(formString(formData, 'token'));
  } catch (error) {
    return failure(locale, error, formData);
  }
  await setAuthCookies(tokens);
  const app = await formApp(formData);
  if (app) redirect(webappUrl(app, app === 'cruising' ? locale : siteLocale(locale), '/login'));
  redirect(await homeAfterSignIn(locale, tokens.user.role));
}
