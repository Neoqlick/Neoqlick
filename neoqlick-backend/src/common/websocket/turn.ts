import { createHmac } from 'node:crypto';

export interface IceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

/** TURN credentials last this long (a long call keeps working). */
const TURN_TTL_SECONDS = 12 * 60 * 60;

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
 * username is `<expiry>:<opaque tag>` (no account id reaches coturn's logs) and the password its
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
    const username = `${Math.floor(now / 1000) + TURN_TTL_SECONDS}:${tag}`;
    const credential = createHmac('sha1', secret).update(username).digest('base64');
    servers.push({ urls: turn, username, credential });
  }
  return servers;
}
