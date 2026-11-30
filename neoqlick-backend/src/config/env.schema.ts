import { z } from 'zod';

/** Treats empty strings (e.g. `SMTP_USER=` in a .env file) as "not set". */
const optionalString = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().optional(),
);

const booleanString = z
  .enum(['true', 'false', '1', '0'])
  .default('false')
  .transform((value) => value === 'true' || value === '1');

const optionalUrl = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z
    .url()
    .optional()
    .transform((value) => value?.replace(/\/+$/, '')),
);

const originList = (fallback: string) =>
  z
    .string()
    .default(fallback)
    .transform((value) =>
      value
        .split(',')
        .map((origin) => origin.trim().replace(/\/+$/, ''))
        .filter((origin) => origin.length > 0),
    );

/** The features of Swipe's social switch (architecture 6.2.1.9), as the env lists name them. */
export const SOCIAL_FEATURE_KEYS = ['flash', 'now'] as const;
export type SocialFeatureKey = (typeof SOCIAL_FEATURE_KEYS)[number];

/** A comma list of feature keys; empty or unset is the empty list, an unknown key stops the boot. */
const socialFeatureList = z
  .string()
  .default('')
  .transform((value) =>
    value
      .split(',')
      .map((item) => item.trim().toLowerCase())
      .filter((item) => item.length > 0),
  )
  .pipe(z.array(z.enum(SOCIAL_FEATURE_KEYS)));

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(4000),
  DATABASE_URL: z.string().min(1),
  CORS_ORIGINS: z
    .string()
    .default('http://localhost:3000')
    .transform((value) =>
      value
        .split(',')
        .map((origin) => origin.trim())
        .filter((origin) => origin.length > 0),
    ),
  /** Neoqlick's main host (the portal), used for links in emails (no trailing slash needed). */
  SITE_URL: z
    .url()
    .default('http://localhost:3000')
    .transform((value) => value.replace(/\/+$/, '')),
  /**
   * The account host (single sign-on, decision 108), for links in emails. Unset: SITE_URL with
   * `account.` before its host.
   */
  ACCOUNT_URL: optionalUrl,
  /** The API as browsers and email clients reach it (`https://api.neoqlick.com/v1`). */
  PUBLIC_API_URL: z.url().default('https://api.neoqlick.com/v1'),
  JWT_ACCESS_SECRET: z.string().min(32),
  /**
   * Keys the hash of a deleted account's email after a serious 18+ suspension (architecture 4.16,
   * decision 120). Unset: derived from JWT_ACCESS_SECRET. Changing it makes the stored hashes
   * match nothing.
   */
  ADULT_BAN_HASH_KEY: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().min(32).optional(),
  ),
  JWT_ACCESS_TTL: z.coerce.number().int().positive().default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(30),
  SMTP_HOST: z.string().min(1).default('localhost'),
  SMTP_PORT: z.coerce.number().int().min(1).max(65_535).default(1025),
  SMTP_SECURE: booleanString,
  SMTP_USER: optionalString,
  SMTP_PASSWORD: optionalString,
  /** Tests only (NODE_ENV=test): each email is also written there as JSON, for browser tests. */
  MAIL_OUTBOX_DIR: optionalString,
  MAIL_FROM: z.string().min(1).default('Neoqlick <hello@neoqlick.com>'),
  /** The team's inbox: the 18+ digest, new reports and verifications go there. */
  TEAM_NOTIFY_TO: z.string().min(1).default('hello@neoqlick.com'),
  /** Folder for profile photos; relative paths resolve against the working directory. */
  UPLOADS_DIR: z.string().min(1).default('./uploads'),
  /** Swipe's photos (architecture 4.10): private, never served by name, apart from UPLOADS_DIR. */
  SWIPE_UPLOADS_DIR: z.string().min(1).default('./swipe-uploads'),
  /** Cruising's photos and videos (architecture 4.15, phase 4): private, never served by name. */
  CRUISING_UPLOADS_DIR: z.string().min(1).default('./cruising-uploads'),
  /** Version of Cruising's rules, terms and privacy policy (architecture 4.15); a new value asks every member to accept again. */
  CRUISING_TERMS_VERSION: z.string().min(1).max(40).default('2026-11-30.1'),
  /** Version of the account terms a sign-up accepts (architecture 4.18, Legal). */
  TERMS_VERSION: z.string().min(1).max(40).default('2026-11-30.1'),
  SEED_ADMIN_EMAIL: optionalString,
  SEED_ADMIN_PASSWORD: optionalString,
  SEED_ADMIN_NAME: optionalString,
  /** Admins must have two-step verification on to use the admin API (production: true). */
  ADMIN_TWO_FACTOR_REQUIRED: booleanString,
  /**
   * Passkeys' relying party (decision 104): a domain every host is under, so one passkey works on
   * the account host and every app. Unset: `neoqlick.com` in production, `localhost` elsewhere.
   */
  WEBAUTHN_RP_ID: optionalString,
  /**
   * Pages passkeys may be used from, comma-separated. Unset: the portal (SITE_URL), the account
   * host (ACCOUNT_URL) and the hosts of the apps and the admin panel.
   */
  WEBAUTHN_ORIGINS: optionalString,
  /** New passwords are refused when Have I Been Pwned lists them (production: true). */
  PASSWORD_BREACH_CHECK: booleanString,
  /** Pages allowed to open the video chat's WebSocket (its Origin header), comma-separated. */
  VIDEOCHAT_ORIGINS: originList(
    'http://videochat.localhost:3000,http://videochat.neoqlick.localhost:3000,http://localhost:3000',
  ),
  /** Only people whose age was verified for real may use the video chat (off: declared 18+). */
  VIDEOCHAT_AGE_VERIFICATION_REQUIRED: booleanString,
  /** coturn's `static-auth-secret`: signs the video chat's short-lived TURN credentials. */
  TURN_SECRET: optionalString,
  /** STUN/TURN URLs given to browsers, comma-separated (stun:… and turn:…); unset: none. */
  TURN_URLS: optionalString,
  /** Web Push (VAPID) keys for the apps' notifications; unset: off. */
  VAPID_PUBLIC_KEY: optionalString,
  VAPID_PRIVATE_KEY: optionalString,
  /** Contact the push services may use (mailto: or https:). */
  VAPID_SUBJECT: z.string().default('mailto:hello@neoqlick.com'),
  /** Free space, in GB, under which Cruising stops accepting uploads (low: warns first). */
  DISK_LOW_GB: z.coerce.number().min(0).default(30),
  DISK_MIN_GB: z.coerce.number().min(0).default(15),
  /**
   * Neoqlick's operator for its emails' footer (4.18, Legal): the trade name and the owner's data.
   * The legal pages render only when a holder name is set.
   */
  LEGAL_TRADE_NAME: optionalString,
  LEGAL_OWNER_NAME: optionalString,
  LEGAL_OWNER_TAX_ID: optionalString,
  LEGAL_OWNER_ADDRESS: optionalString,
  /** Cloudflare Turnstile's secret key: sign-up and sign-in need a valid token; unset: off. */
  TURNSTILE_SECRET_KEY: optionalString,
  /** Features forced off at boot, whatever the switch says (`flash`, `now`); needs a restart. */
  SWIPE_SOCIAL_KILL: socialFeatureList,
  /** Features the owner confirmed for the INVITED and EVERYONE stages (texts and assessment done). */
  SWIPE_SOCIAL_LAUNCH_OK: socialFeatureList,
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

export type Env = z.infer<typeof envSchema>;

/** Used by ConfigModule.forRoot({ validate }). Throws (and aborts boot) on invalid config. */
export function validateEnv(raw: Record<string, unknown>): Env {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${details}`);
  }
  return result.data;
}
