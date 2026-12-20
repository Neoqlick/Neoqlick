import { beforeEach, describe, expect, it, vi } from 'vitest';
import { routing } from '@/i18n/routing';
import { ApiError } from '@/lib/api/errors';
import { languageAction, sharedProfileAction, swipeNotificationsAction } from './actions';

const api = vi.hoisted(() => ({
  updateAccountProfile: vi.fn(),
  updateMe: vi.fn(),
}));
vi.mock('@/lib/api/auth', () => api);
const swipe = vi.hoisted(() => ({ patchSwipeProfile: vi.fn() }));
vi.mock('@/lib/api/swipe', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api/swipe')>()),
  ...swipe,
}));
vi.mock('@/lib/api/cruising', () => ({ updateCruisingProfile: vi.fn() }));
vi.mock('@/lib/api/cruising-notifications', () => ({ setCruisingVisits: vi.fn() }));
vi.mock('@/lib/api/videochat', () => ({ setVideochatPeakAlerts: vi.fn() }));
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
  for (const [key, value] of Object.entries({
    gender: '',
    country: '',
    birthDate: '',
    ...fields,
  })) {
    data.set(key, value);
  }
  return data;
}

const idle = { status: 'idle' } as const;

beforeEach(() => {
  swipe.patchSwipeProfile.mockReset().mockResolvedValue({});
  api.updateAccountProfile.mockReset();
});

describe('the account’s shared profile form', () => {
  it('sends gender and country only when the person changed them, clearing what was emptied', async () => {
    api.updateAccountProfile.mockResolvedValue({});
    const state = await sharedProfileAction('es', idle, form({ gender: 'WOMAN', country: 'ES' }));
    expect(state.status).toBe('success');
    expect(api.updateAccountProfile).toHaveBeenCalledWith({ gender: 'WOMAN', country: 'ES' });
    await sharedProfileAction(
      'es',
      idle,
      form({ gender: '', genderWas: 'MAN', country: 'ES', countryWas: 'ES' }),
    );
    expect(api.updateAccountProfile).toHaveBeenLastCalledWith({ gender: null });
  });

  it('keeps a country outside the old short list', async () => {
    api.updateAccountProfile.mockResolvedValue({});
    await sharedProfileAction('es', idle, form({ country: 'AL', countryWas: 'ES' }));
    expect(api.updateAccountProfile).toHaveBeenCalledWith({ country: 'AL' });
    // Saved as it was: nothing about the country goes out.
    await sharedProfileAction('es', idle, form({ country: 'AL', countryWas: 'AL' }));
    expect(api.updateAccountProfile).toHaveBeenLastCalledWith({});
  });

  it('ignores a gender or country that is not on the lists', async () => {
    api.updateAccountProfile.mockResolvedValue({});
    await sharedProfileAction('es', idle, form({ gender: 'OTHER', country: 'ZZ' }));
    expect(api.updateAccountProfile).toHaveBeenCalledWith({});
  });

  it('sends the date of birth only when it is filled in, and nothing else with it', async () => {
    api.updateAccountProfile.mockResolvedValue({});
    await sharedProfileAction(
      'es',
      idle,
      form({ birthDate: '1985-03-02', country: 'AL', countryWas: 'AL', gender: '', genderWas: '' }),
    );
    expect(api.updateAccountProfile).toHaveBeenCalledWith({ birthDate: '1985-03-02' });
  });

  it('refuses an under-age or impossible date before the API', async () => {
    const underage = await sharedProfileAction('es', idle, form({ birthDate: '2020-01-01' }));
    expect(underage.fieldErrors).toEqual({ birthDate: 'Validation.adult' });
    const invalid = await sharedProfileAction('es', idle, form({ birthDate: '1985-02-31' }));
    expect(invalid.fieldErrors).toEqual({ birthDate: 'Validation.birthDate' });
    expect(api.updateAccountProfile).not.toHaveBeenCalled();
  });

  it('maps the API’s 403 (under 18, nothing changed) and 400 to the date field', async () => {
    api.updateAccountProfile.mockRejectedValueOnce(new ApiError(403, { title: 'Forbidden' }));
    expect(
      (await sharedProfileAction('es', idle, form({ birthDate: '1985-03-02' }))).fieldErrors,
    ).toEqual({ birthDate: 'Validation.adult' });
    api.updateAccountProfile.mockRejectedValueOnce(
      new ApiError(400, { errors: [{ path: 'birthDate', message: 'bad' }] }),
    );
    expect(
      (await sharedProfileAction('es', idle, form({ birthDate: '1985-03-02' }))).fieldErrors,
    ).toEqual({ birthDate: 'Validation.birthDate' });
  });

  it('goes to sign in when the session ended and says a generic error otherwise', async () => {
    api.updateAccountProfile.mockRejectedValueOnce(new ApiError(401, {}));
    await expect(sharedProfileAction('es', idle, form())).rejects.toThrow('REDIRECT /es/login');
    api.updateAccountProfile.mockRejectedValueOnce(new ApiError(500, {}));
    expect((await sharedProfileAction('es', idle, form())).message).toBe('Common.genericError');
  });
});

describe('a change refused because Now is on (409 NOW_ACTIVE)', () => {
  const nowActive = () => new ApiError(409, { code: 'NOW_ACTIVE', title: 'Conflict' });

  it('says so in plain words and keeps what was typed, the date too', async () => {
    api.updateAccountProfile.mockRejectedValueOnce(nowActive());
    const state = await sharedProfileAction(
      'es',
      idle,
      form({ gender: 'WOMAN', country: 'AL', birthDate: '1985-03-02' }),
    );
    expect(state.status).toBe('error');
    expect(state.message).toBe('AccountSite.profile.nowActive');
    expect(state.values).toEqual({ gender: 'WOMAN', country: 'AL', birthDate: '1985-03-02' });
    expect(state.fieldErrors).toBeUndefined();
  });

  it('is not the generic error, and another 409 still is', async () => {
    api.updateAccountProfile.mockRejectedValueOnce(new ApiError(409, { code: 'OTHER' }));
    expect((await sharedProfileAction('es', idle, form())).message).toBe('Common.genericError');
  });

  it('says it too when the form only sends Swipe’s emails or the language', async () => {
    swipe.patchSwipeProfile.mockRejectedValueOnce(nowActive());
    const state = await swipeNotificationsAction('es', idle, form({ emailAlerts: 'on' }));
    expect(state).toEqual({ status: 'error', message: 'AccountSite.profile.nowActive' });
    api.updateMe.mockRejectedValueOnce(nowActive());
    expect((await languageAction('es', idle, form({ locale: 'en' }))).message).toBe(
      'AccountSite.profile.nowActive',
    );
  });

  it('Swipe’s emails send only emailAlerts, with PATCH, and the generic error when there is none', async () => {
    expect((await swipeNotificationsAction('es', idle, form({ emailAlerts: 'on' }))).status).toBe(
      'success',
    );
    await swipeNotificationsAction('es', idle, form());
    expect(swipe.patchSwipeProfile.mock.calls).toEqual([
      [{ emailAlerts: true }],
      [{ emailAlerts: false }],
    ]);
    swipe.patchSwipeProfile.mockRejectedValueOnce(new ApiError(404, { code: 'NOT_FOUND' }));
    expect(await swipeNotificationsAction('es', idle, form({ emailAlerts: 'on' }))).toEqual({
      status: 'error',
      message: 'Common.genericError',
    });
  });
});

describe('the account’s language form', () => {
  it.each(routing.locales)('saves %s as it is', async (value) => {
    api.updateMe.mockReset().mockResolvedValue({});
    const state = await languageAction('es', idle, form({ locale: value }));
    expect(state.status).toBe('success');
    expect(api.updateMe).toHaveBeenCalledWith({ locale: value });
  });

  it.each(['', 'xx', 'EN', 'pt-BR'])('refuses %j and saves nothing', async (value) => {
    api.updateMe.mockReset().mockResolvedValue({});
    const state = await languageAction('es', idle, form({ locale: value }));
    expect(state).toEqual({ status: 'error', message: 'Common.genericError' });
    expect(api.updateMe).not.toHaveBeenCalled();
  });
});
