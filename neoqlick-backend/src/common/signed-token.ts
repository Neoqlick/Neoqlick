import { createHmac, timingSafeEqual } from 'node:crypto';

/** Longest token any verifier looks at; anything longer is refused before it is parsed. */
const MAX_TOKEN_LENGTH = 1024;

function mac(secret: string, domain: string, body: string): Buffer {
  return createHmac('sha256', secret).update(`${domain}:${body}`).digest();
}

/**
 * A token of the form `<payload>.<mac>` (both base64url): an HMAC-SHA256 of the payload under the
 * secret, with a fixed domain prefix so a token made for one purpose never verifies for another
 * (`neoqlick:map-token:v1`, the place tokens' own).
 */
export function signToken(secret: string, domain: string, payload: object): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${mac(secret, domain, body).toString('base64url')}`;
}

/** The payload of a token this secret and domain signed (constant-time compare), else null. */
export function verifyToken(secret: string, domain: string, token: string): unknown {
  if (token.length > MAX_TOKEN_LENGTH) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, signature] = parts as [string, string];
  const given = Buffer.from(signature, 'base64url');
  const expected = mac(secret, domain, body);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as unknown;
  } catch {
    return null;
  }
}
