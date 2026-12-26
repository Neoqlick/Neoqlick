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

/** A URL that an empty variable (`TILES_URL=`) leaves at its default; no trailing slash. */
const urlWithDefault = (fallback: string) =>
  z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z
      .url()
      .default(fallback)
      .transform((value) => value.replace(/\/+$/, '')),
  );

/** An optional whole number that an empty variable (`ESRI_DAILY_TILE_CAP=`) leaves at its default. */
const capWithDefault = (fallback: number) =>
  z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.coerce.number().int().min(1).default(fallback),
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

export const envSchema = z
  .object({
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
     * The account host (single sign-on), for links in emails. Unset: SITE_URL with
     * `account.` before its host.
     */
    ACCOUNT_URL: optionalUrl,
    /** The API as browsers and email clients reach it (`https://api.neoqlick.com/v1`). */
    PUBLIC_API_URL: z.url().default('https://api.neoqlick.com/v1'),
    JWT_ACCESS_SECRET: z.string().min(32),
    /**
     * Keys the hash of a deleted account's email after a serious 18+ suspension. Unset: derived from JWT_ACCESS_SECRET. Changing it makes the stored hashes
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
    /** Tests only (NODE_ENV=test): any value lets the recordings' sweep run, for the job with a real recorder. */
    TEST_RECORDINGS_SWEEP: optionalString,
    MAIL_FROM: z.string().min(1).default('Neoqlick <hello@neoqlick.com>'),
    /** The team's inbox: the 18+ digest, new reports and verifications go there. */
    TEAM_NOTIFY_TO: z.string().min(1).default('hello@neoqlick.com'),
    /** Folder for profile photos; relative paths resolve against the working directory. */
    UPLOADS_DIR: z.string().min(1).default('./uploads'),
    /** Swipe's photos: private, never served by name, apart from UPLOADS_DIR. */
    SWIPE_UPLOADS_DIR: z.string().min(1).default('./swipe-uploads'),
    /** The recordings of Lives: egress writes the pieces here, the API joins them and serves the files. */
    LIVE_RECORDINGS_DIR: z.string().min(1).default('./live-recordings'),
    /** Verification photos, held and quarantined files: their own volume, never served, not backed up. */
    SAFETY_UPLOADS_DIR: z.string().min(1).default('./safety-uploads'),
    /** Cruising's photos and videos: private, never served by name. */
    CRUISING_UPLOADS_DIR: z.string().min(1).default('./cruising-uploads'),
    /** DB-IP country database (.mmdb) the video chat reads; missing: no country is shown. */
    GEOIP_DB_PATH: z.string().min(1).default('/opt/geoip/dbip-country-lite.mmdb'),
    /** Version of Cruising's rules, terms and privacy policy; a new value asks every member to accept again. */
    CRUISING_TERMS_VERSION: z.string().min(1).max(40).default('2026-12-19.1'),
    /** Version of the account terms a sign-up accepts (Legal). */
    TERMS_VERSION: z.string().min(1).max(40).default('2026-11-30.1'),
    SEED_ADMIN_EMAIL: optionalString,
    SEED_ADMIN_PASSWORD: optionalString,
    SEED_ADMIN_NAME: optionalString,
    /** Admins must have two-step verification on to use the admin API (production: true). */
    ADMIN_TWO_FACTOR_REQUIRED: booleanString,
    /**
     * Passkeys' relying party: a domain every host is under, so one passkey works on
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
    /**
     * Keys the opaque, per-person daily TURN usernames (coturn's logs carry no account id). A secret
     * of its own, never derived from TURN_SECRET. Required in production when TURN_SECRET is set;
     * development and tests fall back to a fixed key.
     */
    TURN_USER_KEY: optionalString,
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
     * The most the private archive and the Destacados of Flashes may keep, in GB: the sum
     * of the kept Flash files and the covers. A capacity limit, not a switch: over it new Flashes are
     * not archived and adding to a Destacado answers 507; nothing already kept is deleted.
     */
    SWIPE_ARCHIVE_MAX_GB: z.coerce.number().positive().default(15),
    /**
     * Neoqlick's operator for its emails' footer (Legal): the trade name and the owner's data.
     * The legal pages render only when a holder name is set.
     */
    LEGAL_TRADE_NAME: optionalString,
    LEGAL_OWNER_NAME: optionalString,
    LEGAL_OWNER_TAX_ID: optionalString,
    LEGAL_OWNER_ADDRESS: optionalString,
    /** Cloudflare Turnstile's secret key: sign-up and sign-in need a valid token; unset: off. */
    TURNSTILE_SECRET_KEY: optionalString,
    /**
     * Concurrent Live viewer connections across every Live. Live media is relay-only (TURN): each
     * viewer connection holds about four relay ports of coturn's range (an allocation per TURN URL on
     * each side), shared with the video chat. Beyond it a viewer
     * ticket answers 503 LIVE_CAPACITY.
     */
    LIVE_RELAY_VIEWER_BUDGET: z.coerce.number().int().min(1).default(40),
    /**
     * The SFU (LiveKit): where the API reaches it (`http://livekit:7880`), where browsers
     * reach it (`wss://rtc.neoqlick.com`) and the key pair that signs tokens and verifies webhooks.
     * All four are required in production; elsewhere unset means a Live that asks for the SFU answers
     * 503 LIVE_UNAVAILABLE. They configure where the SFU is, not whether it is used.
     */
    LIVEKIT_URL: optionalUrl,
    LIVEKIT_PUBLIC_URL: optionalString,
    LIVEKIT_API_KEY: optionalString,
    LIVEKIT_API_SECRET: optionalString,
    /**
     * Keys the stable, opaque identity of a person in an SFU room (an HMAC of the room and the
     * account): a secret of its own, never derived from another key. Required in production.
     */
    SFU_IDENTITY_KEY: z.preprocess(
      (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
      z.string().min(32).optional(),
    ),
    /**
     * A capacity, not a switch: the SFU's one budget in units of about 0.5 Mbps (Videochat and call
     * participants 3, Live viewer 1, Live host 4). Live may use 60% of it and Videochat 80%.
     */
    SFU_BUDGET_UNITS: z.coerce.number().int().min(10).default(400),
    /**
     * Satellite view: the ArcGIS Location Platform API key (basemaps
     * only) the API uses to fetch Esri World Imagery tiles. Held only by the API. Unset: no
     * satellite tile is served and the token route says `satellite: false`.
     */
    ESRI_API_KEY: optionalString,
    /** Tiles the API fetches from Esri in a UTC day and in a UTC month; over either, satellite pauses. */
    ESRI_DAILY_TILE_CAP: capWithDefault(40_000),
    ESRI_MONTHLY_TILE_CAP: capWithDefault(1_200_000),
    /**
     * Signs the map tokens (and, later, the place tokens): a secret of its own, never derived from
     * another one. Without it the satellite view is off even when ESRI_API_KEY is set.
     */
    PLACE_TOKEN_SECRET: z.preprocess(
      (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
      z.string().min(32).optional(),
    ),
    /**
     * The place search service of the location sticker (Photon, settable so it can be self-hosted)
     * and the OSM tile upstream of the place page's map. Only the API calls them.
     */
    PLACES_SEARCH_URL: urlWithDefault('https://photon.komoot.io'),
    TILES_URL: urlWithDefault('https://tile.openstreetmap.org'),
    /** The folder of the place tiles' disk cache (a volume in production). */
    SWIPE_TILES_DIR: z.preprocess(
      (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
      z.string().min(1).default('./swipe-tiles'),
    ),
    /**
     * The OpenStreetMap import: where extracts come from (https only, the Geofabrik download server),
     * the `osmium` command and the work folder (a volume of its own in production, mode 0700). None
     * of them switches the feature on or off.
     */
    OSM_EXTRACT_BASE_URL: urlWithDefault('https://download.geofabrik.de'),
    OSMIUM_BIN: z.preprocess(
      (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
      z.string().min(1).default('osmium'),
    ),
    OSM_WORK_DIR: z.preprocess(
      (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
      z.string().min(1).default('./osm-work'),
    ),
    /**
     * IndexNow ("IndexNow" under SEO in the architecture): the key proves the site owns its
     * addresses and is served by the website as `/<key>.txt`. Unset: no pings and no key route,
     * for there is nothing to send (not a feature switch). 8 to 128 hexadecimal characters.
     */
    INDEXNOW_KEY: z.preprocess(
      (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
      z
        .string()
        .regex(/^[0-9a-fA-F]{8,128}$/, '8 to 128 hexadecimal characters (openssl rand -hex 16)')
        .optional(),
    ),
    /** The shared IndexNow endpoint (https only). */
    INDEXNOW_ENDPOINT: urlWithDefault('https://api.indexnow.org/indexnow'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
  })
  .superRefine((env, ctx) => {
    if (!env.INDEXNOW_ENDPOINT.startsWith('https://')) {
      ctx.addIssue({ code: 'custom', path: ['INDEXNOW_ENDPOINT'], message: 'must be https' });
    }
    if (!env.OSM_EXTRACT_BASE_URL.startsWith('https://')) {
      ctx.addIssue({
        code: 'custom',
        path: ['OSM_EXTRACT_BASE_URL'],
        message: 'must be https',
      });
    }
    if (env.NODE_ENV === 'production') {
      for (const name of ['PLACES_SEARCH_URL', 'TILES_URL'] as const) {
        if (!env[name].startsWith('https://')) {
          ctx.addIssue({ code: 'custom', path: [name], message: 'must be https in production' });
        }
      }
    }
    if (env.NODE_ENV === 'production') {
      for (const name of [
        'LIVEKIT_URL',
        'LIVEKIT_PUBLIC_URL',
        'LIVEKIT_API_KEY',
        'LIVEKIT_API_SECRET',
      ] as const) {
        if (!env[name]) {
          ctx.addIssue({ code: 'custom', path: [name], message: 'required in production' });
        }
      }
    }
    if (env.NODE_ENV === 'production' && !env.SFU_IDENTITY_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['SFU_IDENTITY_KEY'],
        message: 'required in production (openssl rand -hex 32)',
      });
    }
    if (env.NODE_ENV === 'production' && env.TURN_SECRET && !env.TURN_USER_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['TURN_USER_KEY'],
        message: 'required in production when TURN_SECRET is set (openssl rand -hex 32)',
      });
    }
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
