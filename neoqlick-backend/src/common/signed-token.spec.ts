import { describe, expect, it } from 'vitest';
import { signToken, verifyToken } from './signed-token.js';

const SECRET = 'a-secret-of-its-own-a-secret-of-its-own';
const DOMAIN = 'neoqlick:map-token:v1';

describe('signed tokens', () => {
  it('verify with the same secret and domain and give the payload back', () => {
    const token = signToken(SECRET, DOMAIN, { a: 1, b: 'two' });
    expect(verifyToken(SECRET, DOMAIN, token)).toEqual({ a: 1, b: 'two' });
  });

  it('are refused under another secret or another domain', () => {
    const token = signToken(SECRET, DOMAIN, { a: 1 });
    expect(verifyToken(`${SECRET}x`, DOMAIN, token)).toBeNull();
    expect(verifyToken(SECRET, 'neoqlick:place-token:v1', token)).toBeNull();
  });

  it('are refused when the payload or the mac is changed, cut or made up', () => {
    const [body, mac] = signToken(SECRET, DOMAIN, { a: 1 }).split('.') as [string, string];
    const forged = Buffer.from(JSON.stringify({ a: 2 })).toString('base64url');
    expect(verifyToken(SECRET, DOMAIN, `${forged}.${mac}`)).toBeNull();
    expect(verifyToken(SECRET, DOMAIN, `${body}.${mac.slice(0, -2)}`)).toBeNull();
    expect(verifyToken(SECRET, DOMAIN, `${body}.`)).toBeNull();
    expect(verifyToken(SECRET, DOMAIN, body)).toBeNull();
    expect(verifyToken(SECRET, DOMAIN, `${body}.${mac}.x`)).toBeNull();
    expect(verifyToken(SECRET, DOMAIN, '')).toBeNull();
    expect(verifyToken(SECRET, DOMAIN, 'x'.repeat(5000))).toBeNull();
  });
});
