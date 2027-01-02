import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/** How long a resume token is valid; the server issues a new one every `RESUME_REISSUE_MS`. */
export const RESUME_TOKEN_TTL_MS = 10 * 60_000;
export const RESUME_REISSUE_MS = 5 * 60_000;
/** How long a call or a group member is kept after its socket closed. */
export const DETACH_MS = 30_000;

const INFO = 'videochat-resume';
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** What a resume token holds. The names are short: the token travels in every `matched`. */
export interface ResumeClaim {
  /** The call's id (1:1) or the group's id: shared by everyone in it, never sent as a reference. */
  c: string;
  /** The account the token was issued to: the socket that presents it must be this account's. */
  m: string;
  /** The partner's account (1:1); empty for a group. */
  p: string;
  /** Whether `m` made the WebRTC offer (the only side that restarts ICE). */
  i: boolean;
  /** A group member's token. */
  g: boolean;
  /** The call or group runs on the SFU (`media: 'sfu'`); absent in every older token. */
  s?: boolean;
  /** Expiry (ms since the epoch). */
  e: number;
  /** Random: the server keeps the ones it issued, and a detach accepts them only once. */
  n: string;
}

/** The key of the tokens: derived from the access secret, never the secret itself. */
export function resumeKey(secret: string): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), INFO, 32));
}

/** AES-256-GCM: `iv | ciphertext | tag`, base64url. The label is authenticated data. */
export function sealResume(key: Buffer, claim: ResumeClaim): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(INFO));
  const body = Buffer.concat([cipher.update(JSON.stringify(claim), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, body, cipher.getAuthTag()]).toString('base64url');
}

/** The claim of a token, or null when it is forged, damaged, from another key or expired. */
export function openResume(
  key: Buffer,
  token: string,
  now: number = Date.now(),
): ResumeClaim | null {
  try {
    const raw = Buffer.from(token, 'base64url');
    if (raw.length <= IV_BYTES + TAG_BYTES) return null;
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, IV_BYTES));
    decipher.setAAD(Buffer.from(INFO));
    decipher.setAuthTag(raw.subarray(raw.length - TAG_BYTES));
    const text = Buffer.concat([
      decipher.update(raw.subarray(IV_BYTES, raw.length - TAG_BYTES)),
      decipher.final(),
    ]).toString('utf8');
    const claim = JSON.parse(text) as Partial<ResumeClaim>;
    if (
      typeof claim.c !== 'string' ||
      typeof claim.m !== 'string' ||
      typeof claim.p !== 'string' ||
      typeof claim.i !== 'boolean' ||
      typeof claim.g !== 'boolean' ||
      (claim.s !== undefined && typeof claim.s !== 'boolean') ||
      typeof claim.e !== 'number' ||
      typeof claim.n !== 'string'
    ) {
      return null;
    }
    return claim.e > now ? (claim as ResumeClaim) : null;
  } catch {
    return null;
  }
}

/** A fresh nonce. */
export function newNonce(): string {
  return randomBytes(12).toString('base64url');
}
