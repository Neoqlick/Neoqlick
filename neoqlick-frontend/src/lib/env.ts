import 'server-only';
import { z } from 'zod';

/**
 * Server-side environment, validated once per process.
 * Only NEXT_PUBLIC_SITE_URL may ever reach the browser; API_URL and SITE_URL stay on the server.
 */
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_URL: z.url().default('http://localhost:4000/v1'),
  /** The portal's main URL: `https://neoqlick.com`. The other hosts are its subdomains. */
  SITE_URL: z.url().default('https://neoqlick.com'),
  /**
   * The account host's URL (`https://account.neoqlick.com`). Unset: `account.` next to SITE_URL.
   * Only used where single sign-on is on.
   */
  ACCOUNT_URL: z.url().optional(),
  /** The API as people reach it (shown in instructions); see `PUBLIC_API_URL` below. */
  PUBLIC_API_URL: z.url().optional(),
  /** Umami (self-hosted analytics), reached from the server only. Unset: no analytics. */
  UMAMI_URL: z.url().optional(),
  UMAMI_WEBSITE_ID: z.uuid().optional(),
  /** The operator behind Neoqlick, shown on the legal pages; without a name those are hidden. */
  LEGAL_OWNER_NAME: z.string().trim().min(1).optional(),
  LEGAL_OWNER_TAX_ID: z.string().trim().min(1).optional(),
  LEGAL_OWNER_ADDRESS: z.string().trim().min(1).optional(),
  /** The trade name Neoqlick is presented under (default `Neoqlick`). */
  TRADE_NAME: z.string().trim().min(1).optional(),
  /**
   * The video chat's signaling WebSocket as browsers open it. Unset: wss://<the page's host>/ws in
   * production (Nginx sends it to the API), the local API otherwise.
   */
  VIDEOCHAT_WS_URL: z.url().optional(),
  /** The media server of Lives as browsers reach it (`wss://rtc.neoqlick.com`), for the pages' policy. */
  LIVEKIT_PUBLIC_URL: z.url().optional(),
  /** Cloudflare Turnstile's public site key: sign-in and sign-up show its widget; unset: none. */
  TURNSTILE_SITE_KEY: z.string().trim().min(1).optional(),
  /**
   * Single sign-on through the account host. `false` only where there is no account host
   * (staging): sign-in and the account pages then stay on the same host.
   */
  ACCOUNT_SSO: z.enum(['true', 'false']).default('true'),
});

const parsed = envSchema.safeParse({
  NODE_ENV: process.env.NODE_ENV,
  API_URL: process.env.API_URL || undefined,
  SITE_URL: process.env.SITE_URL || undefined,
  ACCOUNT_URL: process.env.ACCOUNT_URL || undefined,
  PUBLIC_API_URL: process.env.PUBLIC_API_URL || undefined,
  UMAMI_URL: process.env.UMAMI_URL || undefined,
  UMAMI_WEBSITE_ID: process.env.UMAMI_WEBSITE_ID || undefined,
  LEGAL_OWNER_NAME: process.env.LEGAL_OWNER_NAME || undefined,
  LEGAL_OWNER_TAX_ID: process.env.LEGAL_OWNER_TAX_ID || undefined,
  LEGAL_OWNER_ADDRESS: process.env.LEGAL_OWNER_ADDRESS || undefined,
  TRADE_NAME: process.env.TRADE_NAME || undefined,
  VIDEOCHAT_WS_URL: process.env.VIDEOCHAT_WS_URL || undefined,
  LIVEKIT_PUBLIC_URL: process.env.LIVEKIT_PUBLIC_URL || undefined,
  TURNSTILE_SITE_KEY: process.env.TURNSTILE_SITE_KEY || undefined,
  ACCOUNT_SSO: process.env.ACCOUNT_SSO || undefined,
});

if (!parsed.success) {
  throw new Error(`Invalid environment variables:\n${z.prettifyError(parsed.error)}`);
}

export const env = {
  ...parsed.data,
  /** API base URL without a trailing slash, e.g. http://localhost:4000/v1 */
  API_URL: parsed.data.API_URL.replace(/\/+$/, ''),
  /** Public site URL without a trailing slash, e.g. https://neoqlick.com */
  SITE_URL: parsed.data.SITE_URL.replace(/\/+$/, ''),
  ACCOUNT_URL: parsed.data.ACCOUNT_URL?.replace(/\/+$/, ''),
  isProduction: parsed.data.NODE_ENV === 'production',
  /**
   * The API's public address, for instructions shown to people. API_URL can be internal
   * (http://api:4000 in Docker), so: PUBLIC_API_URL when set, else `https://api.<site host>/v1`,
   * or the local API when the site runs on localhost.
   */
  PUBLIC_API_URL: (
    parsed.data.PUBLIC_API_URL ??
    (new URL(parsed.data.SITE_URL).hostname === 'localhost'
      ? 'http://localhost:4000/v1'
      : `https://api.${new URL(parsed.data.SITE_URL).host}/v1`)
  ).replace(/\/+$/, ''),
  /** Umami base URL without a trailing slash, when analytics is set up. */
  UMAMI_URL: parsed.data.UMAMI_URL?.replace(/\/+$/, ''),
};

/** The legal pages' operator, or undefined while LEGAL_OWNER_NAME isn't set. */
export const legalOwner = parsed.data.LEGAL_OWNER_NAME
  ? {
      name: parsed.data.LEGAL_OWNER_NAME,
      taxId: parsed.data.LEGAL_OWNER_TAX_ID,
      address: parsed.data.LEGAL_OWNER_ADDRESS,
    }
  : undefined;

/** The trade name Neoqlick is presented under (default `Neoqlick`). */
export const TRADE_NAME = parsed.data.TRADE_NAME ?? 'Neoqlick';
