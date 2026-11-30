import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { checkUsernameAction, updateUsernameAction } from './account-actions';

const api = vi.hoisted(() => ({ setUsername: vi.fn(), checkUsername: vi.fn() }));
vi.mock('@/lib/api/auth', () => api);
vi.mock('./session', () => ({ clearAuthCookies: vi.fn() }));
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

function form(username: string): FormData {
  const data = new FormData();
  data.set('username', username);
  return data;
}

const idle = { status: 'idle' } as const;

beforeEach(() => {
  api.setUsername.mockReset();
  api.checkUsername.mockReset();
});

describe('the username form', () => {
  it('changes the username, normalised', async () => {
    api.setUsername.mockResolvedValue({});
    const state = await updateUsernameAction('es', idle, form(' @Neo_Q '));
    expect(api.setUsername).toHaveBeenCalledWith('neo_q');
    expect(state).toMatchObject({ status: 'success', message: 'Account.username.saved' });
  });

  it('cannot remove it, and refuses what Cruising would not take (a dot)', async () => {
    expect((await updateUsernameAction('es', idle, form(''))).fieldErrors).toEqual({
      username: 'Account.username.invalid',
    });
    expect((await updateUsernameAction('es', idle, form('neo.q'))).fieldErrors).toEqual({
      username: 'Account.username.invalid',
    });
    expect(api.setUsername).not.toHaveBeenCalled();
  });

  it('says a username is taken or reserved', async () => {
    api.setUsername.mockRejectedValueOnce(new ApiError(409, { code: 'USERNAME_TAKEN' }));
    expect((await updateUsernameAction('es', idle, form('neo_q'))).fieldErrors).toEqual({
      username: 'Account.username.taken',
    });
    api.setUsername.mockRejectedValueOnce(
      new ApiError(400, { errors: [{ path: 'username', message: 'reserved' }] }),
    );
    expect((await updateUsernameAction('es', idle, form('neo_q'))).fieldErrors).toEqual({
      username: 'Account.username.reserved',
    });
  });

  it('checks availability with the same rule while typing', async () => {
    expect(await checkUsernameAction('neo.q')).toEqual({
      username: 'neo.q',
      available: false,
      reason: 'invalid',
    });
    api.checkUsername.mockResolvedValue({ username: 'neo_q', available: true });
    expect(await checkUsernameAction('@Neo_Q')).toEqual({ username: 'neo_q', available: true });
    expect(api.checkUsername).toHaveBeenCalledWith('neo_q');
  });
});
