import { createHmac } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from './env.schema.js';
import { WEBAPPS, type Webapp } from '../common/webapps.js';

/** Typed, read-only accessors over the validated environment. */
@Injectable()
export class AppConfigService {
  constructor(private readonly config: ConfigService) {}

  /** Values were validated (and defaulted) by validateEnv at boot. */
  private get<K extends keyof Env>(key: K): Env[K] {
    return this.config.get<Env[K]>(key) as Env[K];
  }

  get nodeEnv(): Env['NODE_ENV'] {
    return this.get('NODE_ENV');
  }

  get isProduction(): boolean {
    return this.nodeEnv === 'production';
  }

  get isDevelopment(): boolean {
    return this.nodeEnv === 'development';
  }

  get isTest(): boolean {
    return this.nodeEnv === 'test';
  }

  /** Where emails are also written in tests (browser tests read them); never outside tests. */
  get mailOutboxDir(): string | undefined {
    return this.isTest ? this.get('MAIL_OUTBOX_DIR') : undefined;
  }

  /** Concurrent Live viewer connections allowed across every Live (`LIVE_RELAY_VIEWER_BUDGET`). */
  get liveRelayViewerBudget(): number {
    return this.get('LIVE_RELAY_VIEWER_BUDGET');
  }

  /** The SFU's address and keys, or null when any is unset (only outside production). */
  get livekit(): { url: string; publicUrl: string; apiKey: string; apiSecret: string } | null {
    const url = this.get('LIVEKIT_URL');
    const publicUrl = this.get('LIVEKIT_PUBLIC_URL');
    const apiKey = this.get('LIVEKIT_API_KEY');
    const apiSecret = this.get('LIVEKIT_API_SECRET');
    if (!url || !publicUrl || !apiKey || !apiSecret) return null;
    return { url, publicUrl: publicUrl.replace(/\/+$/, ''), apiKey, apiSecret };
  }

  /** The key of the SFU's stable identities (`SFU_IDENTITY_KEY`), or null when unset (only outside production). */
  get sfuIdentityKey(): string | null {
    return this.get('SFU_IDENTITY_KEY') ?? null;
  }

  /** The SFU's one capacity budget in units (`SFU_BUDGET_UNITS`). */
  get sfuBudgetUnits(): number {
    return this.get('SFU_BUDGET_UNITS');
  }

  /** The Esri key and the two tile caps, or null when no key is set. */
  get esri(): { apiKey: string; dailyCap: number; monthlyCap: number } | null {
    const apiKey = this.get('ESRI_API_KEY');
    if (!apiKey) return null;
    return {
      apiKey,
      dailyCap: this.get('ESRI_DAILY_TILE_CAP'),
      monthlyCap: this.get('ESRI_MONTHLY_TILE_CAP'),
    };
  }

  /** The secret of the map and place tokens (`PLACE_TOKEN_SECRET`); undefined when unset. */
  get placeTokenSecret(): string | undefined {
    return this.get('PLACE_TOKEN_SECRET');
  }

  /** The place search service (`PLACES_SEARCH_URL`, no trailing slash). */
  get placesSearchUrl(): string {
    return this.get('PLACES_SEARCH_URL');
  }

  /** The extract server of the OpenStreetMap import (`OSM_EXTRACT_BASE_URL`, https, no trailing slash). */
  get osmExtractBaseUrl(): string {
    return this.get('OSM_EXTRACT_BASE_URL');
  }

  /** The IndexNow key (`INDEXNOW_KEY`); unset: no pings. */
  get indexNowKey(): string | undefined {
    return this.get('INDEXNOW_KEY');
  }

  /** The IndexNow endpoint (`INDEXNOW_ENDPOINT`, https). */
  get indexNowEndpoint(): string {
    return this.get('INDEXNOW_ENDPOINT');
  }

  /** The `osmium` command (`OSMIUM_BIN`). */
  get osmiumBin(): string {
    return this.get('OSMIUM_BIN');
  }

  /** The import's work folder (`OSM_WORK_DIR`). */
  get osmWorkDir(): string {
    return this.get('OSM_WORK_DIR');
  }

  /** The OSM tile upstream (`TILES_URL`, no trailing slash). */
  get tilesUrl(): string {
    return this.get('TILES_URL');
  }

  /** The folder of the place tiles' disk cache (`SWIPE_TILES_DIR`). */
  get swipeTilesDir(): string {
    return this.get('SWIPE_TILES_DIR');
  }

  get port(): number {
    return this.get('PORT');
  }

  get databaseUrl(): string {
    return this.get('DATABASE_URL');
  }

  /** Allowed origins (CORS_ORIGINS). */
  get corsOrigins(): string[] {
    return this.get('CORS_ORIGINS');
  }

  /** Public URL of the portal, without a trailing slash (links in emails). */
  get siteUrl(): string {
    return this.get('SITE_URL');
  }

  /** The account host, without a trailing slash: account.<SITE_URL's host>. */
  get accountUrl(): string {
    return this.get('ACCOUNT_URL') ?? this.siteUrl.replace('://', '://account.');
  }

  /** The admin panel's host, without a trailing slash: admin.<SITE_URL's host>. */
  get adminUrl(): string {
    return this.siteUrl.replace('://', '://admin.');
  }

  /** The API as browsers and email clients reach it, without a trailing slash. */
  get publicApiUrl(): string {
    return this.get('PUBLIC_API_URL').replace(/\/+$/, '');
  }

  /** Account terms version a sign-up accepts. */
  get termsVersion(): string {
    return this.get('TERMS_VERSION');
  }

  /** The operator of the apps: the trade name and the owner's data (emails' footer). */
  get legal(): { tradeName: string; ownerName?: string; taxId?: string; address?: string } {
    return {
      tradeName: this.get('LEGAL_TRADE_NAME') ?? 'Neoqlick',
      ownerName: this.get('LEGAL_OWNER_NAME'),
      taxId: this.get('LEGAL_OWNER_TAX_ID'),
      address: this.get('LEGAL_OWNER_ADDRESS'),
    };
  }

  get jwtAccessSecret(): string {
    return this.get('JWT_ACCESS_SECRET');
  }

  /** Key of the 18+ apps' banned-email hashes: its own, or derived from the JWT secret. */
  get adultBanHashKey(): string {
    return (
      this.get('ADULT_BAN_HASH_KEY') ??
      createHmac('sha256', this.jwtAccessSecret).update('adult-ban-hash-v1').digest('hex')
    );
  }

  /** Access token lifetime in seconds. */
  get jwtAccessTtl(): number {
    return this.get('JWT_ACCESS_TTL');
  }

  get refreshTokenTtlDays(): number {
    return this.get('REFRESH_TOKEN_TTL_DAYS');
  }

  get smtp(): {
    host: string;
    port: number;
    secure: boolean;
    user: string | undefined;
    password: string | undefined;
  } {
    return {
      host: this.get('SMTP_HOST'),
      port: this.get('SMTP_PORT'),
      secure: this.get('SMTP_SECURE'),
      user: this.get('SMTP_USER'),
      password: this.get('SMTP_PASSWORD'),
    };
  }

  get mailFrom(): string {
    return this.get('MAIL_FROM');
  }

  /** The team's inbox (digests, new reports). */
  get teamNotifyTo(): string {
    return this.get('TEAM_NOTIFY_TO');
  }

  /** Passkeys' relying party ID: `neoqlick.com` in production. */
  get webauthnRpId(): string {
    return this.get('WEBAUTHN_RP_ID') ?? (this.isProduction ? 'neoqlick.com' : 'localhost');
  }

  /** Origins a passkey ceremony may come from: the portal, the account host, every app and the admin. */
  get webauthnOrigins(): string[] {
    const configured = (this.get('WEBAUTHN_ORIGINS') ?? '')
      .split(',')
      .map((origin) => origin.trim().replace(/\/+$/, ''))
      .filter((origin) => origin.length > 0);
    if (configured.length > 0) return configured;
    return [
      ...new Set([
        this.siteUrl,
        this.accountUrl,
        this.adminUrl,
        ...WEBAPPS.map((app) => this.webappUrl(app)),
      ]),
    ];
  }

  get adminTwoFactorRequired(): boolean {
    return this.get('ADMIN_TWO_FACTOR_REQUIRED');
  }

  get passwordBreachCheck(): boolean {
    return this.get('PASSWORD_BREACH_CHECK');
  }

  get uploadsDir(): string {
    return this.get('UPLOADS_DIR');
  }

  /** Off in the tests, that call the sweep themselves, except in the job with a real recorder. */
  get recordingsSweep(): boolean {
    return !this.isTest || !!this.get('TEST_RECORDINGS_SWEEP');
  }

  /** Where the recordings of Lives live (a volume shared with the recorder). */
  get liveRecordingsDir(): string {
    return this.get('LIVE_RECORDINGS_DIR');
  }

  get swipeUploadsDir(): string {
    return this.get('SWIPE_UPLOADS_DIR');
  }

  /** The safety volume: `verification/`, `quarantine/` and `hold/`. */
  get safetyUploadsDir(): string {
    return this.get('SAFETY_UPLOADS_DIR');
  }

  /** The country database of the video chat. */
  get geoipDbPath(): string {
    return this.get('GEOIP_DB_PATH');
  }

  /** Cruising's photos and videos. */
  get cruisingUploadsDir(): string {
    return this.get('CRUISING_UPLOADS_DIR');
  }

  /** Version of Cruising's rules and terms. */
  get cruisingTermsVersion(): string {
    return this.get('CRUISING_TERMS_VERSION');
  }

  /** Free space floors of the disk guard, in bytes. */
  get disk(): { lowBytes: number; minBytes: number } {
    const gb = 1024 ** 3;
    return { lowBytes: this.get('DISK_LOW_GB') * gb, minBytes: this.get('DISK_MIN_GB') * gb };
  }

  /** The capacity of the archive and the Destacados of Flashes, in bytes (`SWIPE_ARCHIVE_MAX_GB`). */
  get swipeArchiveMaxBytes(): number {
    return Math.floor(this.get('SWIPE_ARCHIVE_MAX_GB') * 1024 ** 3);
  }

  /** Origins allowed to open the video chat's WebSocket: VIDEOCHAT_ORIGINS, its own host, the app host. */
  get videochatOrigins(): string[] {
    const configured = this.get('VIDEOCHAT_ORIGINS');
    return [...new Set([...configured, this.webappUrl('videochat'), this.appHostUrl])];
  }

  /** Origins allowed to open Swipe's WebSocket: CORS origins, Swipe's own host, the app host. */
  get swipeOrigins(): string[] {
    const own = this.webappUrl('swipe');
    const dev = this.isProduction
      ? []
      : [
          'http://swipe.localhost:3000',
          'http://swipe.neoqlick.localhost:3000',
          'http://localhost:3000',
        ];
    return [...new Set([...this.corsOrigins, own, this.appHostUrl, ...dev])];
  }

  /** The video chat needs a verified age (not only a declared one). */
  get videochatAgeVerificationRequired(): boolean {
    return this.get('VIDEOCHAT_AGE_VERIFICATION_REQUIRED');
  }

  /** An app's public URL: the site's address with the app's subdomain. */
  webappUrl(app: Webapp): string {
    return this.siteUrl.replace('://', `://${app}.`);
  }

  /** The app host's URL (`https://app.neoqlick.com`): the signed-in screens of the three apps. */
  get appHostUrl(): string {
    return this.siteUrl.replace('://', '://app.');
  }

  /** STUN/TURN for calls: the URLs, coturn's shared secret and the key of the opaque usernames. */
  get turn(): { urls: string[]; secret: string | undefined; userKey: string } {
    const urls = (this.get('TURN_URLS') ?? '')
      .split(',')
      .map((url) => url.trim())
      .filter((url) => url.length > 0);
    // Production validation guarantees the key whenever TURN is on; the fallback is dev and test only.
    return {
      urls,
      secret: this.get('TURN_SECRET'),
      userKey: this.get('TURN_USER_KEY') ?? 'dev-only-turn-user-key',
    };
  }

  /** Web Push for the apps' notifications, when both VAPID keys are set. */
  get vapid(): { publicKey: string; privateKey: string; subject: string } | undefined {
    const publicKey = this.get('VAPID_PUBLIC_KEY');
    const privateKey = this.get('VAPID_PRIVATE_KEY');
    if (!publicKey || !privateKey) return undefined;
    return { publicKey, privateKey, subject: this.get('VAPID_SUBJECT') };
  }

  /** Cloudflare Turnstile's secret key; undefined: no check. */
  get turnstileSecret(): string | undefined {
    return this.get('TURNSTILE_SECRET_KEY');
  }

  get logLevel(): Env['LOG_LEVEL'] {
    return this.get('LOG_LEVEL');
  }
}
