import { describe, expect, it } from 'vitest';
import { birthYearSchema, passwordResetSchema, userCreateSchema, userUpdateSchema } from './admin';

describe('userCreateSchema', () => {
  const base = { name: ' Ada ', email: 'ada@example.com', role: 'ADMIN', locale: 'en' };

  it('trims the name and needs a password', () => {
    const parsed = userCreateSchema.parse({ ...base, password: 'a-long-password-1' });
    expect(parsed.name).toBe('Ada');
    expect(userCreateSchema.safeParse({ ...base, password: '' }).success).toBe(false);
  });

  it('refuses a short password, a bad email and an unknown role', () => {
    expect(userCreateSchema.safeParse({ ...base, password: 'short' }).success).toBe(false);
    expect(userCreateSchema.safeParse({ ...base, email: 'nope' }).success).toBe(false);
    expect(userCreateSchema.safeParse({ ...base, role: 'ROOT' }).success).toBe(false);
  });
});

describe('userUpdateSchema and passwordResetSchema', () => {
  it('accepts a complete update', () => {
    expect(
      userUpdateSchema.safeParse({ name: 'Ada', role: 'CLIENT', isActive: true, locale: 'es' })
        .success,
    ).toBe(true);
  });

  it('takes an optional year of birth of someone 18 to 120', () => {
    const now = new Date('2026-11-30T00:00:00Z');
    const year = birthYearSchema(now);
    expect(year.parse('')).toBeUndefined();
    expect(year.parse(' 1990 ')).toBe(1990);
    expect(year.parse('2007')).toBe(2007);
    // Someone born in 2008 may still be 17.
    expect(year.safeParse('2008').success).toBe(false);
    expect(year.safeParse('1905').success).toBe(false);
    expect(year.safeParse('abcd').success).toBe(false);
    const update = { name: 'Ada', role: 'CLIENT', isActive: true, locale: 'es' };
    expect(userUpdateSchema.parse({ ...update, birthYear: '1990' }).birthYear).toBe(1990);
    expect(userUpdateSchema.safeParse({ ...update, birthYear: '1999x' }).success).toBe(false);
  });

  it('wants a password of at least 12 characters', () => {
    expect(passwordResetSchema.safeParse({ password: '12345678901' }).success).toBe(false);
    expect(passwordResetSchema.safeParse({ password: '123456789012' }).success).toBe(true);
  });
});
