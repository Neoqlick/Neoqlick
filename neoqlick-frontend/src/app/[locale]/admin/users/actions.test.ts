import { beforeEach, describe, expect, it, vi } from 'vitest';
import { updateUserAction } from './actions';

const api = vi.hoisted(() => ({ adminUpdateUser: vi.fn() }));
vi.mock('@/lib/api/users', () => ({
  adminUpdateUser: api.adminUpdateUser,
  adminCreateUser: vi.fn(),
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
});

describe('the admin user edit', () => {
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

  it('refuses a year that would make the account under 18', async () => {
    const underage = String(new Date().getUTCFullYear() - 10);
    const state = await updateUserAction('es', 'u1', idle, form({ birthYear: underage }));
    expect(state.fieldErrors).toEqual({ birthYear: 'Validation.birthYear' });
    expect(api.adminUpdateUser).not.toHaveBeenCalled();
  });
});
