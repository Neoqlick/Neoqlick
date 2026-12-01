import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { completeAction } from './actions';

const api = vi.hoisted(() => ({ completeAccount: vi.fn(), getAccountProfile: vi.fn() }));
vi.mock('@/lib/api/auth', () => api);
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

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries({ locale: 'es', ...fields })) data.set(key, value);
  return data;
}

const idle = { status: 'idle' } as const;

beforeEach(() => {
  api.completeAccount.mockReset();
  api.getAccountProfile.mockReset();
});

describe('the completion form', () => {
  it('sends only the fields the page asked for', async () => {
    api.completeAccount.mockResolvedValue({});
    await expect(completeAction(idle, form({ birthDate: '1990-05-17' }))).rejects.toThrow(
      'REDIRECT /es',
    );
    expect(api.completeAccount).toHaveBeenLastCalledWith({ birthDate: '1990-05-17' });

    await expect(completeAction(idle, form({ username: ' @Neo_Q ' }))).rejects.toThrow(
      'REDIRECT /es',
    );
    expect(api.completeAccount).toHaveBeenLastCalledWith({ username: 'neo_q' });
  });

  it('goes back to the app it came from, or to the single sign-on step it interrupted', async () => {
    api.completeAccount.mockResolvedValue({});
    await expect(
      completeAction(idle, form({ username: 'neo_q', birthDate: '1990-05-17', app: 'swipe' })),
    ).rejects.toThrow('REDIRECT https://swipe.neoqlick.com/es/login');
    expect(api.completeAccount).toHaveBeenLastCalledWith({
      username: 'neo_q',
      birthDate: '1990-05-17',
    });

    const authorize = '/es/authorize?client=cruising&state=abc';
    await expect(
      completeAction(idle, form({ username: 'neo_q', app: 'cruising', next: authorize })),
    ).rejects.toThrow(`REDIRECT ${authorize}`);
  });

  it('never follows an address that is not a path of this host', async () => {
    api.completeAccount.mockResolvedValue({});
    await expect(
      completeAction(idle, form({ username: 'neo_q', next: 'https://evil.example/es/x' })),
    ).rejects.toThrow('REDIRECT /es');
    await expect(
      completeAction(idle, form({ username: 'neo_q', app: 'admin', next: '//evil.example' })),
    ).rejects.toThrow('REDIRECT /es');
  });

  it('checks the date and the username before the API', async () => {
    const underage = await completeAction(idle, form({ birthDate: '2020-01-01' }));
    expect(underage.fieldErrors).toEqual({ birthDate: 'Validation.adult' });
    expect(underage.values).toEqual({ birthDate: '2020-01-01' });
    const bad = await completeAction(idle, form({ username: 'a.b' }));
    expect(bad.fieldErrors).toEqual({ username: 'Validation.username' });
    expect(api.completeAccount).not.toHaveBeenCalled();
  });

  it('maps the API’s 403 and 400 to the date of birth', async () => {
    api.completeAccount.mockRejectedValueOnce(new ApiError(403, { title: 'Forbidden' }));
    expect((await completeAction(idle, form({ birthDate: '1990-05-17' }))).fieldErrors).toEqual({
      birthDate: 'Validation.adult',
    });
    api.completeAccount.mockRejectedValueOnce(
      new ApiError(400, { errors: [{ path: 'birthDate', message: 'bad' }] }),
    );
    expect((await completeAction(idle, form({ birthDate: '1990-05-17' }))).fieldErrors).toEqual({
      birthDate: 'Validation.birthDate',
    });
  });

  it('says a username is taken only for USERNAME_TAKEN', async () => {
    api.completeAccount.mockRejectedValueOnce(new ApiError(409, { code: 'USERNAME_TAKEN' }));
    expect((await completeAction(idle, form({ username: 'taken_name' }))).fieldErrors).toEqual({
      username: 'Register.usernameTaken',
    });
    // A bare 409 is not "taken": a generic error, the form kept.
    api.completeAccount.mockRejectedValueOnce(new ApiError(409, { title: 'Conflict' }));
    const bare = await completeAction(idle, form({ username: 'neo_q' }));
    expect(bare.fieldErrors).toBeUndefined();
    expect(bare.message).toBe('AccountSite.complete.error');
  });

  it('goes on, or reloads the page, when a value was already set (ALREADY_SET)', async () => {
    api.completeAccount.mockRejectedValue(new ApiError(409, { code: 'ALREADY_SET' }));
    // Finished in another tab: nothing is missing any more.
    api.getAccountProfile.mockResolvedValueOnce({ missing: [] });
    await expect(completeAction(idle, form({ username: 'neo_q' }))).rejects.toThrow('REDIRECT /es');
    // Something is still missing: the page again, asking only for that, keeping where to go back.
    api.getAccountProfile.mockResolvedValueOnce({ missing: ['birthDate'] });
    await expect(completeAction(idle, form({ username: 'neo_q', app: 'swipe' }))).rejects.toThrow(
      'REDIRECT https://account.neoqlick.com/es/complete?app=swipe',
    );
  });

  it('sends a signed-out person to sign in and keeps the form on other failures', async () => {
    api.completeAccount.mockRejectedValueOnce(new ApiError(401, {}));
    await expect(completeAction(idle, form({ username: 'neo_q' }))).rejects.toThrow(
      'REDIRECT /es/login',
    );
    api.completeAccount.mockRejectedValueOnce(new ApiError(500, {}));
    const state = await completeAction(idle, form({ username: 'neo_q' }));
    expect(state.message).toBe('AccountSite.complete.error');
    expect(state.values).toEqual({ username: 'neo_q' });
  });

  it('says “stop Now first” when Now is on and the year would change, keeping what was typed', async () => {
    api.completeAccount.mockRejectedValueOnce(new ApiError(409, { code: 'NOW_ACTIVE' }));
    const state = await completeAction(idle, form({ birthDate: '1990-05-17' }));
    expect(state).toEqual({
      status: 'error',
      message: 'AccountSite.profile.nowActive',
      values: { birthDate: '1990-05-17' },
    });
  });
});
