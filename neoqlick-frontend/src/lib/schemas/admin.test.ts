import { describe, expect, it } from 'vitest';
import { passwordResetSchema, userCreateSchema, userUpdateSchema } from './admin';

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

  it('wants a password of at least 12 characters', () => {
    expect(passwordResetSchema.safeParse({ password: '12345678901' }).success).toBe(false);
    expect(passwordResetSchema.safeParse({ password: '123456789012' }).success).toBe(true);
  });
});
