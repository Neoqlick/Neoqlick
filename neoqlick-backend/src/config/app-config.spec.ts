import { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';
import { AppConfigService } from './app-config.service.js';
import { validateEnv } from './env.schema.js';

function config(extra: Record<string, string> = {}): AppConfigService {
  const env = validateEnv({
    DATABASE_URL: 'postgresql://x:y@localhost:5432/z',
    JWT_ACCESS_SECRET: 'unit-test-secret-unit-test-secret-1234',
    SITE_URL: 'https://neoqlick.com/',
    ...extra,
  });
  return new AppConfigService(new ConfigService(env as unknown as Record<string, unknown>));
}

const LIVEKIT = {
  LIVEKIT_URL: 'http://livekit:7880',
  LIVEKIT_PUBLIC_URL: 'wss://rtc.neoqlick.com/',
  LIVEKIT_API_KEY: 'key',
  LIVEKIT_API_SECRET: 'secret',
};

describe('AppConfigService', () => {
  it('requires the SFU settings in production and reads them elsewhere when all are set', () => {
    expect(() => config({ NODE_ENV: 'production' })).toThrow(/LIVEKIT_URL: required in production/);
    expect(() => config({ NODE_ENV: 'production', ...LIVEKIT, LIVEKIT_API_KEY: '' })).toThrow(
      /LIVEKIT_API_KEY/,
    );
    expect(config().livekit).toBeNull();
    expect(config({ ...LIVEKIT, LIVEKIT_API_SECRET: '' }).livekit).toBeNull();
    expect(config(LIVEKIT).livekit).toEqual({
      url: 'http://livekit:7880',
      publicUrl: 'wss://rtc.neoqlick.com',
      apiKey: 'key',
      apiSecret: 'secret',
    });
  });

  it('sweeps the recordings of Lives always, and in the tests only when they ask', () => {
    const production = { NODE_ENV: 'production', ...LIVEKIT, SFU_IDENTITY_KEY: 'k'.repeat(32) };
    expect(config(production).recordingsSweep).toBe(true);
    expect(config({ NODE_ENV: 'development' }).recordingsSweep).toBe(true);
    expect(config({ NODE_ENV: 'test' }).recordingsSweep).toBe(false);
    expect(config({ NODE_ENV: 'test', TEST_RECORDINGS_SWEEP: '1' }).recordingsSweep).toBe(true);
  });

  it('reads the SFU identity key and budget; the key is required in production and at least 32 characters', () => {
    const key = 'k'.repeat(32);
    const prod = { NODE_ENV: 'production', ...LIVEKIT };
    expect(() => config(prod)).toThrow(/SFU_IDENTITY_KEY: required in production/);
    expect(() => config({ ...prod, SFU_IDENTITY_KEY: 'short' })).toThrow(/SFU_IDENTITY_KEY/);
    expect(config({ ...prod, SFU_IDENTITY_KEY: key }).sfuIdentityKey).toBe(key);
    expect(config().sfuIdentityKey).toBeNull();
    expect(config({ SFU_IDENTITY_KEY: '' }).sfuIdentityKey).toBeNull();
    expect(config().sfuBudgetUnits).toBe(400);
    expect(config({ SFU_BUDGET_UNITS: '200' }).sfuBudgetUnits).toBe(200);
    expect(() => config({ SFU_BUDGET_UNITS: '0' })).toThrow(/SFU_BUDGET_UNITS/);
  });

  it('derives the account host and the apps from SITE_URL', () => {
    const c = config();
    expect(c.siteUrl).toBe('https://neoqlick.com');
    expect(c.accountUrl).toBe('https://account.neoqlick.com');
    expect(c.adminUrl).toBe('https://admin.neoqlick.com');
    expect(c.webappUrl('cruising')).toBe('https://cruising.neoqlick.com');
    expect(c.webappUrl('swipe')).toBe('https://swipe.neoqlick.com');
    expect(c.webappUrl('videochat')).toBe('https://videochat.neoqlick.com');
  });

  it('lets ACCOUNT_URL override the account host', () => {
    expect(config({ ACCOUNT_URL: 'https://login.neoqlick.com/' }).accountUrl).toBe(
      'https://login.neoqlick.com',
    );
  });

  it('allows the video chat WebSocket from its own host and the app host next to the configured origins', () => {
    const c = config({ VIDEOCHAT_ORIGINS: 'http://localhost:3000' });
    expect(c.videochatOrigins).toEqual([
      'http://localhost:3000',
      'https://videochat.neoqlick.com',
      'https://app.neoqlick.com',
    ]);
    // Already configured by hand: listed once.
    expect(
      config({ VIDEOCHAT_ORIGINS: 'https://app.neoqlick.com' }).videochatOrigins.filter(
        (origin) => origin === 'https://app.neoqlick.com',
      ),
    ).toHaveLength(1);
  });

  it('allows Swipe’s WebSocket (chat and Lives) from Swipe’s host and the app host, not another app’s', () => {
    const production = { NODE_ENV: 'production', ...LIVEKIT, SFU_IDENTITY_KEY: 'k'.repeat(32) };
    const c = config({ ...production, CORS_ORIGINS: 'https://neoqlick.com' });
    expect(c.swipeOrigins).toEqual([
      'https://neoqlick.com',
      'https://swipe.neoqlick.com',
      'https://app.neoqlick.com',
    ]);
  });

  it('uses neoqlick.com as the passkey relying party in production only', () => {
    expect(config().webauthnRpId).toBe('localhost');
    expect(
      config({ NODE_ENV: 'production', ...LIVEKIT, SFU_IDENTITY_KEY: 'k'.repeat(32) }).webauthnRpId,
    ).toBe('neoqlick.com');
    expect(config({ WEBAUTHN_RP_ID: 'account.localhost' }).webauthnRpId).toBe('account.localhost');
  });

  it('passkeys may be used from the portal, the account host, the admin and every app', () => {
    expect(config().webauthnOrigins).toEqual([
      'https://neoqlick.com',
      'https://account.neoqlick.com',
      'https://admin.neoqlick.com',
      'https://videochat.neoqlick.com',
      'https://swipe.neoqlick.com',
      'https://cruising.neoqlick.com',
    ]);
  });

  it('names the operator, falling back to the trade name Neoqlick', () => {
    expect(config().legal).toEqual({
      tradeName: 'Neoqlick',
      ownerName: undefined,
      taxId: undefined,
      address: undefined,
    });
    expect(
      config({ LEGAL_TRADE_NAME: 'Neoqlick', LEGAL_OWNER_NAME: 'Ana', LEGAL_OWNER_TAX_ID: 'X1' })
        .legal,
    ).toMatchObject({ ownerName: 'Ana', taxId: 'X1' });
  });

  it('derives a stable ban-hash key from the JWT secret', () => {
    expect(config().adultBanHashKey).toHaveLength(64);
    expect(config({ ADULT_BAN_HASH_KEY: 'k'.repeat(40) }).adultBanHashKey).toBe('k'.repeat(40));
  });
});
