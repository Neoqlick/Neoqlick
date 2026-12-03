import { createHmac } from 'node:crypto';

export interface IceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

/**
 * A TURN credential expires 24 hours after the next UTC midnight: 24 to 48 hours of life (a call is
 * never renewed mid-call, so it must outlast any call), and the
 * same expiry for every ticket of a person on one UTC day, so the whole username (which coturn's
 * `user-quota` counts) is stable for the day.
 */
const TURN_GRACE_SECONDS = 24 * 60 * 60;
const DAY_MS = 24 * 60 * 60 * 1000;

export function turnExpiry(now: number): number {
  const nextMidnight = (Math.floor(now / DAY_MS) + 1) * DAY_MS;
  return nextMidnight / 1000 + TURN_GRACE_SECONDS;
}

/**
 * The opaque part of a TURN username: the first 16 characters of base64url(HMAC-SHA256(key,
 * `<userId>:<UTC day>`)). Stable for a person during a UTC day (so coturn's per-user quota counts a
 * person, not a ticket) and impossible to link back to an account without the key.
 */
export function turnUserTag(userKey: string, userId: string, now: number): string {
  const day = new Date(now).toISOString().slice(0, 10);
  return createHmac('sha256', userKey).update(`${userId}:${day}`).digest('base64url').slice(0, 16);
}

/**
 * STUN as configured; TURN with time-limited credentials (coturn's `use-auth-secret`): the
 * username is `<expiry>:<opaque tag>` (stable for the person's UTC day; no account id reaches
 * coturn's logs) and the password its
 * HMAC-SHA1 with the shared secret. Shared by the web apps that make calls (the video chat).
 */
export function iceServersFor(
  turnConfig: { urls: string[]; secret: string | undefined; userKey: string },
  who: string,
  now: number = Date.now(),
): IceServer[] {
  const { urls, secret } = turnConfig;
  const stun = urls.filter((url) => url.startsWith('stun:'));
  const turn = urls.filter((url) => url.startsWith('turn:') || url.startsWith('turns:'));
  const servers: IceServer[] = [];
  if (stun.length > 0) servers.push({ urls: stun });
  if (turn.length > 0 && secret) {
    const tag = turnUserTag(turnConfig.userKey, who, now);
    const username = `${turnExpiry(now)}:${tag}`;
    const credential = createHmac('sha1', secret).update(username).digest('base64');
    servers.push({ urls: turn, username, credential });
  }
  return servers;
}

export interface IceConfig {
  iceServers: IceServer[];
  iceTransportPolicy: 'relay' | 'all';
  /** When the credentials stop working (ms since the epoch). */
  expiresAt: number;
  /** The server's clock when this was made (ms): `expiresAt - now` is the time left. */
  now: number;
}

/**
 * What a call is built with: ONLY TURN entries with credentials (no `stun:`, so no address is
 * learnt outside the relay) and `iceTransportPolicy: 'relay'`. Without TURN, development and
 * tests get every entry and `'all'`; production gets `undefined` (the caller answers 503).
 */
export function relayIceConfig(
  turnConfig: { urls: string[]; secret: string | undefined; userKey: string },
  who: string,
  production: boolean,
  now: number = Date.now(),
): IceConfig | undefined {
  const servers = iceServersFor(turnConfig, who, now);
  const relays = servers.filter((server) => server.credential !== undefined);
  if (relays.length > 0) {
    return {
      iceServers: relays,
      iceTransportPolicy: 'relay',
      expiresAt: turnExpiry(now) * 1000,
      now,
    };
  }
  if (production) return undefined;
  return {
    iceServers: servers,
    iceTransportPolicy: 'all',
    expiresAt: turnExpiry(now) * 1000,
    now,
  };
}
