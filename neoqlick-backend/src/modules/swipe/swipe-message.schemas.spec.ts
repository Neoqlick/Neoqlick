import { describe, expect, it } from 'vitest';
import { messageSchema } from './swipe.schemas.js';

const FLASH = '3f1c2b4e-5d6a-4b7c-8d9e-0a1b2c3d4e5f';

/** The body of a chat message: the live one, and the one that answers a Flash (design flash-v3, 3.3). */
describe('messageSchema', () => {
  it('is the plain message without a flashId: its text trimmed, nothing else kept', () => {
    expect(messageSchema.parse({ text: '  hola ' })).toEqual({ text: 'hola' });
    expect(messageSchema.parse({ text: 'hola', other: 1 })).toEqual({ text: 'hola' });
  });

  it('carries a flashId that is an id', () => {
    expect(messageSchema.parse({ text: 'hola', flashId: FLASH })).toEqual({
      text: 'hola',
      flashId: FLASH,
    });
  });

  it.each(['', 'nope', 5, null, {}, ' '])('refuses a flashId of %j', (flashId) => {
    expect(messageSchema.safeParse({ text: 'hola', flashId }).success).toBe(false);
  });

  it('still needs a text, trimmed and at most 1000 characters', () => {
    expect(messageSchema.safeParse({ flashId: FLASH }).success).toBe(false);
    expect(messageSchema.safeParse({ text: '   ', flashId: FLASH }).success).toBe(false);
    expect(messageSchema.safeParse({ text: 'x'.repeat(1001) }).success).toBe(false);
  });
});
