import { z } from 'zod';
import { countrySchema } from '../../common/countries.js';
import { accountLocaleSchema, localeSchema } from '../../common/schemas/common.schemas.js';
import { WEBAPPS } from '../../common/webapps.js';

export const loginSchema = z
  .object({
    email: z.email().max(254),
    password: z.string().min(1).max(1024),
    /** Cloudflare Turnstile's token (required while TURNSTILE_SECRET_KEY is set). */
    captcha: z.string().max(4096).optional(),
  })
  .strict();
export type LoginInput = z.infer<typeof loginSchema>;

export const refreshSchema = z
  .object({
    refreshToken: z.string().min(1).max(512),
  })
  .strict();
export type RefreshInput = z.infer<typeof refreshSchema>;

export const logoutSchema = refreshSchema;
export type LogoutInput = RefreshInput;

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(1024),
    newPassword: z.string().min(12).max(256),
    /** The caller's own session, which stays signed in; every other session is revoked. */
    refreshToken: z.string().min(1).max(512),
  })
  .strict();
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

export const usernameField = z.string().trim().toLowerCase().max(40);

/** YYYY-MM-DD: checked (18 to 120) and never stored: only the year is kept. */
export const birthDateSchema = z.iso.date();

/** The account's gender, shared by the three apps. */
export const ACCOUNT_GENDERS = ['WOMAN', 'MAN', 'NONBINARY'] as const;
export const accountGenderSchema = z.enum(ACCOUNT_GENDERS);

export const countryCodeSchema = countrySchema;

const signupFields = {
  /** The name shown in the three apps; its availability is checked by `UsernameService`. */
  username: usernameField,
  birthDate: birthDateSchema,
  password: z.string().min(12).max(256),
  /** Language of their account (seven languages; emails go out in EN or ES). */
  locale: accountLocaleSchema,
  /** They read and accept the privacy policy (the terms below carry it too). */
  acceptPrivacy: z.literal(true).optional(),
};

/** Self-registration. */
export const registerSchema = z
  .object({
    ...signupFields,
    email: z.email().max(254),
    /** Honeypot: humans never see this field, bots fill it in. */
    website: z.string().max(500).optional(),
    /** Signed up from one of the apps: the emailed links lead back to it. */
    app: z.enum(WEBAPPS).optional(),
    /** The account terms and being 18 or older (recorded as `termsVersion` and `termsAcceptedAt`). */
    acceptTerms: z.literal(true),
    /** Cloudflare Turnstile's token (required while TURNSTILE_SECRET_KEY is set). */
    captcha: z.string().max(4096).optional(),
  })
  .strict();
export type RegisterInput = z.infer<typeof registerSchema>;

export const confirmSignupSchema = z.object({ token: z.string().min(1).max(512) }).strict();
export type ConfirmSignupInput = z.infer<typeof confirmSignupSchema>;

export const requestPasswordResetSchema = z
  .object({
    email: z.email().max(254),
    /** Language of the email and of the page its link opens. */
    locale: localeSchema.default('en'),
  })
  .strict();
export type RequestPasswordResetInput = z.infer<typeof requestPasswordResetSchema>;

export const confirmPasswordResetSchema = z
  .object({
    token: z.string().min(1).max(512),
    newPassword: z.string().min(12).max(256),
  })
  .strict();
export type ConfirmPasswordResetInput = z.infer<typeof confirmPasswordResetSchema>;

/** A 6-digit authenticator code or a recovery code (`xxxx-xxxx`). */
const twoFactorCodeSchema = z.string().trim().min(6).max(32);

export const verifyTwoFactorSchema = z
  .object({ challengeToken: z.string().min(1).max(2048), code: twoFactorCodeSchema })
  .strict();
export type VerifyTwoFactorInput = z.infer<typeof verifyTwoFactorSchema>;

export const enableTwoFactorSchema = z
  .object({
    code: z
      .string()
      .trim()
      .regex(/^\d{6}$/),
  })
  .strict();
export type EnableTwoFactorInput = z.infer<typeof enableTwoFactorSchema>;

export const disableTwoFactorSchema = z
  .object({ password: z.string().min(1).max(1024), code: twoFactorCodeSchema })
  .strict();
export type DisableTwoFactorInput = z.infer<typeof disableTwoFactorSchema>;

export const updateMeSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    locale: accountLocaleSchema.optional(),
  })
  .strict();
export type UpdateMeInput = z.infer<typeof updateMeSchema>;

/** Usernames: 3–20 of a-z, 0-9 and `_`: Cruising's pattern, so one name works in every app. */
export const USERNAME_PATTERN = /^[a-z0-9_]{3,20}$/;

/** A nickname someone left stays theirs this long. */
export const NICKNAME_HOLD_MS = 14 * 24 * 60 * 60 * 1000;

/** Names nobody can take: the team's, the platform's and the apps'. */
export const RESERVED_USERNAMES = new Set([
  'admin',
  'administrator',
  'neoqlick',
  'support',
  'soporte',
  'help',
  'ayuda',
  'root',
  'api',
  'www',
  'mail',
  'email',
  'security',
  'seguridad',
  'staff',
  'team',
  'equipo',
  'system',
  'sistema',
  'moderator',
  'moderador',
  'official',
  'oficial',
  'hello',
  'info',
  'contact',
  'contacto',
  'videochat',
  'swipe',
  'cruising',
  'portal',
  'null',
  'undefined',
  'anonymous',
  // Cruising's generic words.
  'member',
  'members',
  'miembro',
  'miembros',
  'nickname',
  'apodo',
  'deleted',
  'eliminado',
  'unknown',
  'desconocido',
  // The addresses of pages at the root of an app's host: a profile is at `<app host>/<username>`
  // and a page always wins. Compared without `_` and `.`, so `_next` is `next`.
  // The website's `PAGE_ADDRESSES` (`src/lib/profile-address.ts`) must all be refused here; its test
  // reads this list.
  'account',
  'app',
  'archive',
  'auth',
  'avatar',
  'chats',
  'contacts',
  'create',
  'deck',
  'favorites',
  'flash',
  'health',
  'highlight',
  'img',
  'legal',
  'locales',
  'login',
  'manifest',
  'map',
  'matches',
  'media',
  'meetups',
  'messages',
  'new',
  'next',
  'notices',
  'notifications',
  'live',
  'lives',
  'now',
  'people',
  'photos',
  'place',
  'places',
  'privacy',
  'recording',
  'recordings',
  'register',
  'robots',
  'room',
  'rooms',
  'rules',
  'settings',
  'sitemap',
  'spots',
  'takedown',
  'terms',
  'trips',
  'vercel',
]);

/** What the member says of themselves on the account's profile page. */
export const updateProfileSchema = z
  .object({
    /** Omitted: unchanged. null clears. */
    gender: accountGenderSchema.nullable().optional(),
    country: countryCodeSchema.nullable().optional(),
    /** A corrected date of birth: the same check as at sign-up; only the year is kept. */
    birthDate: birthDateSchema.optional(),
  })
  .strict();
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

/** Only what the account is missing (the completion page). */
export const completionSchema = z
  .object({
    birthDate: birthDateSchema.optional(),
    username: usernameField.optional(),
  })
  .strict();
export type CompletionInput = z.infer<typeof completionSchema>;

export const setUsernameSchema = z.object({ username: usernameField.nullable() }).strict();
export type SetUsernameInput = z.infer<typeof setUsernameSchema>;

export const usernameQuerySchema = z.object({ username: usernameField }).strict();
export type UsernameQuery = z.infer<typeof usernameQuerySchema>;

export const changeEmailSchema = z
  .object({
    email: z.email().max(254),
    password: z.string().min(1).max(1024),
    /** Language of the confirmation email and of the page its link opens. */
    locale: localeSchema.default('en'),
  })
  .strict();
export type ChangeEmailInput = z.infer<typeof changeEmailSchema>;

export const confirmEmailChangeSchema = z.object({ token: z.string().min(1).max(512) }).strict();
export type ConfirmEmailChangeInput = z.infer<typeof confirmEmailChangeSchema>;

export const deleteAccountSchema = z.object({ password: z.string().min(1).max(1024) }).strict();
export type DeleteAccountInput = z.infer<typeof deleteAccountSchema>;
