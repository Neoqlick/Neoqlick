import { createHmac } from 'node:crypto';

/** `p_` a participant of a 1:1 or group call, `h_` a Live's host, `v_` a Live's viewer. */
export type SfuIdentityPrefix = 'p' | 'h' | 'v';

/**
 * The stable, opaque identity of a person in a room: the prefix and the first 16 characters of
 * base64url(HMAC-SHA256(key, room + ':' + account id)). One per person per room, so a rejoin reuses
 * it; it cannot be linked to an account without the key, nor across rooms.
 */
export function sfuIdentity(
  key: string,
  prefix: SfuIdentityPrefix,
  room: string,
  accountId: string,
): string {
  const digest = createHmac('sha256', key).update(`${room}:${accountId}`).digest('base64url');
  return `${prefix}_${digest.slice(0, 16)}`;
}
