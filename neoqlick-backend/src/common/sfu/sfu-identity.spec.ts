import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { sfuIdentity } from './sfu-identity.js';

const KEY = 'a'.repeat(64);
const ROOM = 'ac_0b4f5c8e-1111-4222-8333-444455556666';
const ACCOUNT = '9f0c7a1e-2222-4333-8444-555566667777';

describe('sfuIdentity', () => {
  it('is the prefix and the first 16 characters of base64url(HMAC(key, room:account))', () => {
    const expected = createHmac('sha256', KEY).update(`${ROOM}:${ACCOUNT}`).digest('base64url');
    expect(sfuIdentity(KEY, 'p', ROOM, ACCOUNT)).toBe(`p_${expected.slice(0, 16)}`);
    expect(sfuIdentity(KEY, 'h', ROOM, ACCOUNT)).toMatch(/^h_[A-Za-z0-9_-]{16}$/);
    expect(sfuIdentity(KEY, 'v', ROOM, ACCOUNT)).toMatch(/^v_[A-Za-z0-9_-]{16}$/);
  });

  it('is stable for a person and a room, so a rejoin reuses it', () => {
    expect(sfuIdentity(KEY, 'p', ROOM, ACCOUNT)).toBe(sfuIdentity(KEY, 'p', ROOM, ACCOUNT));
  });

  it('differs across rooms, across people and across keys, so it links to nothing without the key', () => {
    const base = sfuIdentity(KEY, 'p', ROOM, ACCOUNT);
    expect(sfuIdentity(KEY, 'p', `${ROOM}x`, ACCOUNT)).not.toBe(base);
    expect(sfuIdentity(KEY, 'p', ROOM, `${ACCOUNT}x`)).not.toBe(base);
    expect(sfuIdentity('b'.repeat(64), 'p', ROOM, ACCOUNT)).not.toBe(base);
  });

  it('holds no part of the account id or the room name', () => {
    const identity = sfuIdentity(KEY, 'p', ROOM, ACCOUNT);
    expect(identity).not.toContain(ACCOUNT.slice(0, 8));
    expect(identity).not.toContain(ROOM.slice(3, 11));
  });
});
