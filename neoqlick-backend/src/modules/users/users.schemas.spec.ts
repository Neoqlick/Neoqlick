import { describe, expect, it } from 'vitest';
import { createUserSchema, updateUserSchema } from './users.schemas.js';

describe('updateUserSchema.locale', () => {
  it.each(['en', 'es', 'fr', 'de', 'it', 'pt', 'pt-br'])(
    'takes %s, the account language',
    (locale) => {
      expect(updateUserSchema.safeParse({ locale }).success).toBe(true);
    },
  );

  it.each(['nl', 'EN', '', 'pt-BR', 'pt_br'])('refuses %j', (locale) => {
    expect(updateUserSchema.safeParse({ locale }).success).toBe(false);
  });

  it('leaves the language alone when it is not sent', () => {
    expect(updateUserSchema.parse({ name: 'Ana' })).toEqual({ name: 'Ana' });
  });
});

describe('createUserSchema.locale', () => {
  const base = { email: 'a@b.test', name: 'Ana', password: 'a-long-password-1', role: 'CLIENT' };

  it.each(['en', 'es', 'fr', 'de', 'it', 'pt', 'pt-br'])('takes %s', (locale) => {
    expect(createUserSchema.parse({ ...base, locale }).locale).toBe(locale);
  });

  it('defaults to English and refuses another language', () => {
    expect(createUserSchema.parse(base).locale).toBe('en');
    expect(createUserSchema.safeParse({ ...base, locale: 'nl' }).success).toBe(false);
  });
});
