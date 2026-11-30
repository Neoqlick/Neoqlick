import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { registerAction } from './actions';

const api = vi.hoisted(() => ({ register: vi.fn(), confirmSignup: vi.fn() }));
vi.mock('@/lib/api/auth', () => api);
vi.mock('@/lib/auth/session', () => ({ setAuthCookies: vi.fn() }));
vi.mock('@/lib/webapp-request', () => ({
  requestWebapp: vi.fn(async () => null),
  homeAfterSignIn: vi.fn(async () => '/en'),
}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));
// Messages come back as their keys, so the tests read what was said, not how.
vi.mock('next-intl/server', () => ({
  getTranslations: async ({ namespace }: { namespace: string }) => {
    return (key: string) => `${namespace}.${key}`;
  },
}));

/** A sign-up form as the browser sends it. */
function form(overrides: Record<string, string> = {}): FormData {
  const data = new FormData();
  const fields: Record<string, string> = {
    locale: 'es',
    username: '  @Neo_Q ',
    birthDate: '1990-05-17',
    email: 'neo@example.com',
    password: 'a long enough password',
    acceptTerms: 'on',
    acceptPrivacy: 'on',
    website: '',
    ...overrides,
  };
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

const idle = { status: 'idle' } as const;

beforeEach(() => {
  api.register.mockReset();
});

describe('the sign-up form', () => {
  it('sends the username and the date of birth, and no real name or adult tick', async () => {
    api.register.mockResolvedValue(undefined);
    await expect(registerAction(idle, form())).rejects.toThrow(
      'REDIRECT /es/register?sent=neo%40example.com',
    );
    const sent = api.register.mock.calls[0]![0] as Record<string, unknown>;
    expect(sent).toMatchObject({
      username: 'neo_q',
      birthDate: '1990-05-17',
      email: 'neo@example.com',
      acceptTerms: true,
      acceptPrivacy: true,
      locale: 'es',
    });
    expect(sent).not.toHaveProperty('name');
    expect(sent).not.toHaveProperty('confirmAdult');
  });

  it('asks for the password once: no repeated field is read or needed', async () => {
    api.register.mockResolvedValue(undefined);
    const data = form();
    expect(data.has('confirmPassword')).toBe(false);
    await expect(registerAction(idle, data)).rejects.toThrow('REDIRECT');
    expect(api.register.mock.calls[0]![0]).toMatchObject({ password: 'a long enough password' });
    expect(api.register.mock.calls[0]![0]).not.toHaveProperty('confirmPassword');
  });

  it('refuses an under-age date, an invalid username and missing terms before the API', async () => {
    const underage = await registerAction(idle, form({ birthDate: '2020-01-01' }));
    expect(underage.fieldErrors).toEqual({ birthDate: 'Validation.adult' });
    const bad = await registerAction(idle, form({ username: 'a.b' }));
    expect(bad.fieldErrors).toEqual({ username: 'Validation.username' });
    const noTerms = await registerAction(idle, form({ acceptTerms: '' }));
    expect(noTerms.fieldErrors).toEqual({ acceptTerms: 'Validation.terms' });
    expect(api.register).not.toHaveBeenCalled();
  });

  it('keeps what was typed, never the passwords', async () => {
    const state = await registerAction(idle, form({ birthDate: '2020-01-01' }));
    expect(state.values).toEqual({
      username: '@Neo_Q',
      birthDate: '2020-01-01',
      email: 'neo@example.com',
      acceptTerms: 'on',
      acceptPrivacy: 'on',
    });
    expect(JSON.stringify(state)).not.toContain('a long enough password');
  });

  it('maps the API’s 403 to the date of birth', async () => {
    api.register.mockRejectedValue(new ApiError(403, { title: 'Forbidden' }));
    const state = await registerAction(idle, form());
    expect(state.fieldErrors).toEqual({ birthDate: 'Validation.adult' });
    expect(state.values?.birthDate).toBe('1990-05-17');
    expect(state.values).not.toHaveProperty('password');
  });

  it('maps a 400 on birthDate to the date and a 409 or 400 on username to the username', async () => {
    api.register.mockRejectedValueOnce(
      new ApiError(400, { errors: [{ path: 'birthDate', message: 'bad' }] }),
    );
    expect((await registerAction(idle, form())).fieldErrors).toEqual({
      birthDate: 'Validation.birthDate',
    });
    api.register.mockRejectedValueOnce(
      new ApiError(409, { title: 'Conflict', code: 'USERNAME_TAKEN' }),
    );
    expect((await registerAction(idle, form())).fieldErrors).toEqual({
      username: 'Register.usernameTaken',
    });
    api.register.mockRejectedValueOnce(
      new ApiError(400, { errors: [{ path: 'username', message: 'reserved' }] }),
    );
    expect((await registerAction(idle, form())).fieldErrors).toEqual({
      username: 'Register.usernameReserved',
    });
  });

  it('keeps the other answers as before', async () => {
    api.register.mockRejectedValueOnce(new ApiError(429, {}));
    expect((await registerAction(idle, form())).message).toBe('Register.rateLimited');
    api.register.mockRejectedValueOnce(
      new ApiError(400, { errors: [{ path: 'password', message: 'breached' }] }),
    );
    expect((await registerAction(idle, form())).fieldErrors).toEqual({
      password: 'Validation.breachedPassword',
    });
  });
});
