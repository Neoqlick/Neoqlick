import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { validateEnv } from '../../config/env.schema.js';
import { iceServersFor, relayIceConfig, turnExpiry, turnUserTag } from './turn.js';

const config = {
  urls: ['turn:turn.test:3479?transport=udp', 'turns:turn.test:5349?transport=tcp'],
  secret: 's3cret',
  userKey: 'user-key',
};
const DAY = Date.parse('2026-12-03T10:00:00Z');

function tag(id: string, now: number, key?: string): string | undefined {
  return username(id, now, key).split(':')[1];
}

function username(userId: string, now: number, userKey = config.userKey): string {
  const [server] = iceServersFor({ ...config, userKey }, userId, now);
  return server?.username ?? '';
}

describe('TURN usernames', () => {
  it('are <expiry>:<16 url-safe characters> and never carry the account id', () => {
    const name = username('0f8fad5b-d9cb-469f-a165-70867728950e', DAY);
    expect(name).toMatch(new RegExp(`^${turnExpiry(DAY)}:[A-Za-z0-9_-]{16}$`));
    expect(name).not.toContain('0f8fad5b');
  });

  it('stay the same for a person during a UTC day', () => {
    expect(tag('u1', DAY)).toBe(tag('u1', Date.parse('2026-12-03T00:00:00Z')));
    expect(tag('u1', DAY)).toBe(tag('u1', Date.parse('2026-12-03T23:59:59Z')));
  });

  it('differ across days, people and keys', () => {
    expect(tag('u1', DAY)).not.toBe(tag('u1', Date.parse('2026-12-04T00:00:00Z')));
    expect(tag('u1', DAY)).not.toBe(tag('u2', DAY));
    expect(tag('u1', DAY)).not.toBe(tag('u1', DAY, 'other-key'));
  });

  it('are the same whole username for every ticket of a person on one UTC day', () => {
    const morning = username('u1', Date.parse('2026-12-03T00:00:01Z'));
    expect(username('u1', Date.parse('2026-12-03T23:59:59Z'))).toBe(morning);
    expect(username('u1', Date.parse('2026-12-04T00:00:01Z'))).not.toBe(morning);
    expect(username('u2', Date.parse('2026-12-03T00:00:01Z'))).not.toBe(morning);
  });

  it('live 24 to 48 hours', () => {
    const first = Date.parse('2026-12-03T00:00:00Z');
    const last = Date.parse('2026-12-03T23:59:59Z');
    expect(turnExpiry(first) * 1000 - first).toBe(48 * 3600 * 1000);
    expect(turnExpiry(last) * 1000 - last).toBeGreaterThanOrEqual(24 * 3600 * 1000);
    expect(turnExpiry(last) * 1000 - last).toBeLessThan(25 * 3600 * 1000);
  });

  it('are the documented HMAC-SHA256 of the id and the UTC day', () => {
    const expected = createHmac('sha256', 'user-key')
      .update('u1:2026-12-03')
      .digest('base64url')
      .slice(0, 16);
    expect(turnUserTag('user-key', 'u1', DAY)).toBe(expected);
  });

  it('carry a credential coturn can check', () => {
    const [server] = iceServersFor(config, 'u1', DAY);
    expect(server?.username?.split(':')[0]).toBe(String(turnExpiry(DAY)));
    expect(server?.credential).toBe(
      createHmac('sha1', 's3cret')
        .update(server?.username ?? '')
        .digest('base64'),
    );
  });
});

describe('TURN_USER_KEY', () => {
  const base = { DATABASE_URL: 'postgresql://x', JWT_ACCESS_SECRET: 'x'.repeat(40) };

  it('is required in production when TURN_SECRET is set', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'production', TURN_SECRET: 's' })).toThrow(
      /TURN_USER_KEY/,
    );
    expect(() =>
      validateEnv({ ...base, NODE_ENV: 'production', TURN_SECRET: 's', TURN_USER_KEY: 'k' }),
    ).not.toThrow(/TURN_USER_KEY/);
  });

  it('is not needed in development or without TURN', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'development', TURN_SECRET: 's' })).not.toThrow(
      /TURN_USER_KEY/,
    );
    expect(() => validateEnv({ ...base, NODE_ENV: 'production' })).not.toThrow(/TURN_USER_KEY/);
  });
});

describe('relayIceConfig', () => {
  const withStun = { ...config, urls: ['stun:turn.test:3478', ...config.urls] };

  it('keeps only TURN entries with credentials, relay policy, and drops stun', () => {
    const ice = relayIceConfig(withStun, 'u1', true, DAY);
    expect(ice?.iceTransportPolicy).toBe('relay');
    expect(ice?.iceServers).toHaveLength(1);
    expect(ice?.iceServers[0]?.urls).toEqual(config.urls);
    expect(JSON.stringify(ice)).not.toContain('stun:');
    expect(ice?.expiresAt).toBe(turnExpiry(DAY) * 1000);
    expect(ice?.now).toBe(DAY);
  });

  it('works with the planned udp+turns value too', () => {
    expect(relayIceConfig(config, 'u1', true, DAY)?.iceServers[0]?.urls).toEqual(config.urls);
  });

  it('is undefined in production without TURN and "all" otherwise', () => {
    const none = { urls: ['stun:turn.test:3478'], secret: undefined, userKey: 'k' };
    expect(relayIceConfig(none, 'u1', true, DAY)).toBeUndefined();
    expect(relayIceConfig({ ...config, secret: undefined }, 'u1', true, DAY)).toBeUndefined();
    expect(relayIceConfig(none, 'u1', false, DAY)?.iceTransportPolicy).toBe('all');
  });
});
