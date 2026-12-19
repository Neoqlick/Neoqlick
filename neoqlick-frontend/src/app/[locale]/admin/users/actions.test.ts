import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { createUserAction, updateUserAction } from './actions';

const api = vi.hoisted(() => ({ adminUpdateUser: vi.fn(), adminCreateUser: vi.fn() }));
vi.mock('@/lib/api/users', () => ({
  adminUpdateUser: api.adminUpdateUser,
  adminCreateUser: api.adminCreateUser,
  adminDeleteUser: vi.fn(),
  adminGetUser: vi.fn(),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async ({ namespace }: { namespace: string }) => {
    return (key: string) => `${namespace}.${key}`;
  },
}));

function form(fields: Record<string, string> = {}): FormData {
  const data = new FormData();
  const all = { name: 'Ada', role: 'CLIENT', isActive: 'on', locale: 'es', ...fields };
  for (const [key, value] of Object.entries(all)) data.set(key, value);
  return data;
}

const idle = { status: 'idle' } as const;

beforeEach(() => {
  api.adminUpdateUser.mockReset().mockResolvedValue({});
  api.adminCreateUser.mockReset().mockResolvedValue({});
});

describe('the admin user create', () => {
  const create = (locale: string) =>
    form({ email: 'a@b.test', password: 'a-long-password-1', locale });

  it.each(['en', 'es', 'fr', 'de', 'it', 'pt'])('creates an account in %s', async (value) => {
    await expect(createUserAction('en', idle, create(value))).rejects.toThrow('REDIRECT');
    expect(api.adminCreateUser).toHaveBeenCalledWith(expect.objectContaining({ locale: value }));
  });

  it('refuses a language that is not one of the six', async () => {
    const state = await createUserAction('en', idle, create('nl'));
    expect(state.status).toBe('error');
    expect(api.adminCreateUser).not.toHaveBeenCalled();
  });
});

describe('the admin user edit', () => {
  it.each(['en', 'es', 'fr', 'de', 'it', 'pt'])(
    'keeps the account language %s when only the name changes',
    async (value) => {
      const state = await updateUserAction(
        'en',
        'u1',
        idle,
        form({ name: 'Ada B', locale: value }),
      );
      expect(state.status).toBe('success');
      expect(api.adminUpdateUser).toHaveBeenCalledWith(
        'u1',
        expect.objectContaining({ name: 'Ada B', locale: value }),
      );
    },
  );

  it('refuses a language that is not one of the six', async () => {
    const state = await updateUserAction('en', 'u1', idle, form({ locale: 'nl' }));
    expect(state.status).toBe('error');
    expect(api.adminUpdateUser).not.toHaveBeenCalled();
  });

  it('sends a corrected year of birth', async () => {
    const state = await updateUserAction(
      'es',
      'u1',
      idle,
      form({ birthYear: '1985', birthYearWas: '1990' }),
    );
    expect(state.status).toBe('success');
    expect(api.adminUpdateUser).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({ birthYear: 1985 }),
    );
  });

  it('leaves the year out when it is empty or unchanged (every change is logged)', async () => {
    await updateUserAction('es', 'u1', idle, form({ birthYear: '', birthYearWas: '1990' }));
    await updateUserAction('es', 'u1', idle, form({ birthYear: '1990', birthYearWas: '1990' }));
    expect(api.adminUpdateUser).toHaveBeenCalledTimes(2);
    for (const call of api.adminUpdateUser.mock.calls) {
      expect(call[1]).not.toHaveProperty('birthYear');
    }
  });

  it('does not validate or send a year that is as it was, even one now out of range', async () => {
    await updateUserAction('es', 'u1', idle, form({ birthYear: '2012', birthYearWas: '2012' }));
    expect(api.adminUpdateUser).toHaveBeenCalledTimes(1);
    expect(api.adminUpdateUser.mock.calls[0]![1]).not.toHaveProperty('birthYear');
  });

  it('says an account without a year only gets it from the member (HTTP 409)', async () => {
    api.adminUpdateUser.mockRejectedValueOnce(new ApiError(409, { title: 'Conflict' }));
    const state = await updateUserAction('es', 'u1', idle, form({ birthYear: '1985' }));
    expect(state.fieldErrors).toEqual({ birthYear: 'Admin.users.noBirthYear' });
  });

  it('refuses a year that would make the account under 18', async () => {
    const underage = String(new Date().getUTCFullYear() - 10);
    const state = await updateUserAction('es', 'u1', idle, form({ birthYear: underage }));
    expect(state.fieldErrors).toEqual({ birthYear: 'Validation.birthYear' });
    expect(api.adminUpdateUser).not.toHaveBeenCalled();
  });
});
