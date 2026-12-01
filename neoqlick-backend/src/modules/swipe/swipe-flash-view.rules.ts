/** Rules of opening a Flash and getting its file (design flash-v3, 3.2 and 6). */
import { createHash, randomBytes } from 'node:crypto';

/** The token of an opening works this long (`expiresIn` of the answer is in seconds). */
export const TOKEN_TTL_MS = 60_000;
export const TOKEN_EXPIRES_IN = TOKEN_TTL_MS / 1000;

/** Opens a member may make in an hour, any outcome after the body is checked (in memory). */
export const OPENS_PER_HOUR = 60;
const HOUR_MS = 60 * 60 * 1000;
/** The members with nothing in the last hour are forgotten at most this often. */
const PRUNE_EVERY_MS = 60_000;

/** What a token looks like: 32 random bytes in base64url. Anything else is not one. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const isTokenShaped = (token: string): boolean => TOKEN_PATTERN.test(token);

/** A new token: 32 random bytes. Only its hash is stored. */
export function newFlashToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashToken(token) };
}

export const hashToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: string): boolean => UUID_PATTERN.test(value);

/**
 * The opens of each member in the last hour, in memory, on this instance (a restart resets them).
 * A sliding window: an open is let in while fewer than `OPENS_PER_HOUR` fall within the hour
 * before it, and every open that is let in counts. The caller's clock decides.
 */
export class OpenCounter {
  private readonly opens = new Map<string, number[]>();
  private prunedAt = 0;

  /** Counts an open and returns true, or returns false (and counts nothing) when over the limit. */
  take(memberId: string, now: Date, limit = OPENS_PER_HOUR): boolean {
    if (now.getTime() - this.prunedAt >= PRUNE_EVERY_MS) {
      this.prunedAt = now.getTime();
      this.prune(now);
    }
    const since = now.getTime() - HOUR_MS;
    const recent = (this.opens.get(memberId) ?? []).filter((at) => at > since);
    if (recent.length >= limit) {
      this.opens.set(memberId, recent);
      return false;
    }
    recent.push(now.getTime());
    this.opens.set(memberId, recent);
    return true;
  }

  /** Forgets members with nothing in the last hour, so the map never grows without end. */
  prune(now: Date): void {
    const since = now.getTime() - HOUR_MS;
    for (const [member, opens] of this.opens) {
      if (opens.every((at) => at <= since)) this.opens.delete(member);
    }
  }
}

/** The six reactions of a Flash (design flash-v3, 3.3), stored as the enum, drawn by the website. */
export const REACTION_KINDS = ['HEART', 'FIRE', 'EYES', 'WOW', 'LAUGH', 'CLAP'] as const;
export type ReactionKind = (typeof REACTION_KINDS)[number];

/**
 * The reference of a person in an author's list (never their id): 24 hex characters of the SHA-256
 * of the Flash and the person. It means something only for that Flash, so two Flashes never show
 * the same person under the same reference.
 */
export function viewerRef(flashId: string, viewerId: string): string {
  return createHash('sha256')
    .update(`flash-viewer:${flashId}:${viewerId}`)
    .digest('hex')
    .slice(0, 24);
}

/** What a reference looks like: anything else is not one. */
export const isViewerRefShaped = (value: string): boolean => /^[0-9a-f]{24}$/.test(value);
