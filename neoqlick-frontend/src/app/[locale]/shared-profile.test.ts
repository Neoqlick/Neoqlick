import { beforeEach, describe, expect, it, vi } from 'vitest';
import { swipeNotificationsAction } from './account/actions';
import { profileAction as cruisingProfile } from './cruising/actions';
import { profileAction as swipeProfile } from './swipe/actions';

const api = vi.hoisted(() => ({
  updateCruisingProfile: vi.fn(),
  saveSwipeProfile: vi.fn(),
  getSwipeStatus: vi.fn(),
}));
vi.mock('@/lib/api/cruising', async (original) => ({
  ...(await original<object>()),
  updateCruisingProfile: api.updateCruisingProfile,
}));
vi.mock('@/lib/api/swipe', async (original) => ({
  ...(await original<object>()),
  saveSwipeProfile: api.saveSwipeProfile,
  getSwipeStatus: api.getSwipeStatus,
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
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

const idle = { status: 'idle' } as const;

beforeEach(() => {
  api.updateCruisingProfile.mockReset().mockResolvedValue({});
  api.saveSwipeProfile.mockReset().mockResolvedValue({});
  api.getSwipeStatus.mockReset();
});

describe('gender and country belong to the account', () => {
  it('Swipe’s e-mail switch sends neither', async () => {
    api.getSwipeStatus.mockResolvedValue({
      profile: {
        nickname: 'neo_q',
        gender: 'WOMAN',
        country: 'AL',
        seeking: [],
        interests: [],
        bio: null,
        ageMin: 18,
        ageMax: 99,
        sameCountry: false,
        emailAlerts: false,
        blurPhotos: false,
      },
    });
    const state = await swipeNotificationsAction('es', idle, form({ emailAlerts: 'on' }));
    expect(state.status).toBe('success');
    const sent = api.saveSwipeProfile.mock.calls[0]![0] as Record<string, unknown>;
    expect(sent.emailAlerts).toBe(true);
    expect(sent).not.toHaveProperty('gender');
    expect(sent).not.toHaveProperty('country');
  });

  it('Cruising’s profile sends no country when only the bio changed', async () => {
    await cruisingProfile('es', idle, form({ bio: 'Sunsets', country: 'AL', countryWas: 'AL' }));
    const sent = api.updateCruisingProfile.mock.calls[0]![0] as Record<string, unknown>;
    expect(sent.bio).toBe('Sunsets');
    expect(sent).not.toHaveProperty('country');
  });

  it('Cruising’s profile sends a country outside the old list when it was changed', async () => {
    await cruisingProfile('es', idle, form({ bio: '', country: 'AL', countryWas: 'ES' }));
    expect(api.updateCruisingProfile.mock.calls[0]![0]).toMatchObject({ country: 'AL' });
    await cruisingProfile('es', idle, form({ bio: '', country: '', countryWas: 'AL' }));
    expect(api.updateCruisingProfile.mock.calls[1]![0]).toMatchObject({ country: null });
  });

  it('Cruising’s profile does not send what the form does not show', async () => {
    await cruisingProfile('es', idle, form({ bio: 'x' }));
    expect(api.updateCruisingProfile.mock.calls[0]![0]).not.toHaveProperty('country');
  });

  it('Swipe’s profile sends gender and country only when changed', async () => {
    await swipeProfile(
      idle,
      form({
        locale: 'es',
        gender: 'WOMAN',
        genderWas: 'WOMAN',
        country: 'AL',
        countryWas: 'ES',
      }),
    );
    const sent = api.saveSwipeProfile.mock.calls[0]![0] as Record<string, unknown>;
    expect(sent).not.toHaveProperty('gender');
    expect(sent.country).toBe('AL');
  });
});
