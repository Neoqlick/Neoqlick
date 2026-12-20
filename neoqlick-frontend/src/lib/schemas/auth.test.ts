import { describe, expect, it } from 'vitest';
import messages from '@/messages/en.json';
import { isValidationKey } from '../forms';
import { loginSchema, registerSchema } from './auth';

function firstMessages(result: {
  success: boolean;
  error?: { issues: { path: PropertyKey[]; message: string }[] };
}) {
  const found: Record<string, string> = {};
  for (const issue of result.error?.issues ?? []) found[String(issue.path[0])] ??= issue.message;
  return found;
}

describe('the account forms’ own messages', () => {
  it('say what an empty email, password, username and date need, not "required"', () => {
    const empty = firstMessages(
      registerSchema.safeParse({
        username: '',
        birthDate: '',
        email: '',
        password: '',
        acceptPrivacy: false,
        acceptTerms: false,
      }),
    );
    expect(empty).toMatchObject({
      username: 'usernameRequired',
      birthDate: 'birthDateRequired',
      email: 'emailRequired',
    });
    const login = firstMessages(loginSchema.safeParse({ email: '', password: '' }));
    expect(login).toEqual({ email: 'emailRequired', password: 'passwordRequired' });
  });

  it('give an email example for a malformed address', () => {
    const bad = firstMessages(loginSchema.safeParse({ email: 'nope', password: 'x' }));
    expect(bad.email).toBe('email');
    expect(messages.Validation.email).toContain('name@example.com');
  });

  it('are all known validation keys with copy', () => {
    for (const key of [
      'emailRequired',
      'passwordRequired',
      'birthDateRequired',
      'usernameRequired',
    ]) {
      expect(isValidationKey(key)).toBe(true);
      expect(messages.Validation[key as keyof typeof messages.Validation]).toBeTruthy();
    }
  });
});
