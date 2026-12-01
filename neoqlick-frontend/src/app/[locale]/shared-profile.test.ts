import { beforeEach, describe, expect, it, vi } from 'vitest';
import { swipeNotificationsAction } from './account/actions';
import { profileAction as cruisingProfile } from './cruising/actions';

const api = vi.hoisted(() => ({
  updateCruisingProfile: vi.fn(),
  patchSwipeProfile: vi.fn(),
}));
vi.mock('@/lib/api/cruising', async (original) => ({
  ...(await original<object>()),
  updateCruisingProfile: api.updateCruisingProfile,
}));
vi.mock('@/lib/api/swipe', async (original) => ({
  ...(await original<object>()),
  patchSwipeProfile: api.patchSwipeProfile,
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
  api.patchSwipeProfile.mockReset().mockResolvedValue({});
});

describe('gender and country belong to the account', () => {
  it('Swipe’s e-mail switch sends neither', async () => {
    const state = await swipeNotificationsAction('es', idle, form({ emailAlerts: 'on' }));
    expect(state.status).toBe('success');
    const sent = api.patchSwipeProfile.mock.calls[0]![0] as Record<string, unknown>;
    expect(sent.emailAlerts).toBe(true);
    expect(sent).not.toHaveProperty('gender');
    expect(sent).not.toHaveProperty('country');
  });

  it('Cruising’s profile sends only its own fields, whatever the form carries', async () => {
    // Nothing in Cruising's website has a country field any more (the tour's was removed); a page
    // loaded before the deploy, or a forged form, still posts one: it must not reach the account.
    const state = await cruisingProfile(
      'es',
      idle,
      form({
        bio: 'Sunsets',
        country: 'AL',
        countryWas: 'ES',
        gender: 'MAN',
        genderWas: '',
        lookingFor: 'CHAT',
        showAge: 'on',
      }),
    );
    expect(state.status).toBe('success');
    expect(api.updateCruisingProfile).toHaveBeenCalledTimes(1);
    const sent = api.updateCruisingProfile.mock.calls[0]![0] as Record<string, unknown>;
    expect(sent).toEqual({ bio: 'Sunsets', lookingFor: ['CHAT'], showAge: true });
    expect(sent).not.toHaveProperty('country');
    expect(sent).not.toHaveProperty('gender');
  });

  it('Cruising’s profile ignores a country from an old page without calling it invalid', async () => {
    const state = await cruisingProfile('es', idle, form({ bio: 'x', country: 'ZZ' }));
    expect(state.status).toBe('success');
  });
});
