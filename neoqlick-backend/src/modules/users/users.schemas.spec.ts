import { describe, expect, it } from 'vitest';
import { updateUserSchema } from './users.schemas.js';

describe('updateUserSchema.locale', () => {
  it.each(['en', 'es', 'fr', 'de', 'it', 'pt'])('takes %s, the account language', (locale) => {
    expect(updateUserSchema.safeParse({ locale }).success).toBe(true);
  });

  it.each(['nl', 'EN', '', 'pt-BR'])('refuses %j', (locale) => {
    expect(updateUserSchema.safeParse({ locale }).success).toBe(false);
  });

  it('leaves the language alone when it is not sent', () => {
    expect(updateUserSchema.parse({ name: 'Ana' })).toEqual({ name: 'Ana' });
  });
});
