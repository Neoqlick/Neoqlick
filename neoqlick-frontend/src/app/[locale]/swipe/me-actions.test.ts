import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import {
  deletePhotoAction,
  notificationsSectionAction,
  privacySectionAction,
  profileSectionAction,
  searchSectionAction,
} from './actions';

const api = vi.hoisted(() => ({
  patched: [] as unknown[],
  answer: (async () => ({})) as () => Promise<unknown>,
  patchSwipeProfile: async (body: unknown) => {
    api.patched.push(body);
    return api.answer();
  },
  revalidated: [] as unknown[][],
}));
vi.mock('@/lib/api/swipe', async (original) => ({
  ...(await original<object>()),
  patchSwipeProfile: api.patchSwipeProfile,
  deleteSwipePhoto: async () => api.answer(),
}));
vi.mock('next/cache', () => ({
  revalidatePath: (...args: unknown[]) => {
    api.revalidated.push(args);
  },
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async ({ namespace }: { namespace: string }) => {
    return (key: string, values?: Record<string, unknown>) =>
      `${namespace}.${key}${values && 'max' in values ? `:${String(values.max)}` : ''}`;
  },
}));

const idle = { status: 'idle' } as const;

function form(fields: Record<string, string | string[]> = {}): FormData {
  const data = new FormData();
  data.set('locale', 'es');
  for (const [key, value] of Object.entries(fields)) {
    for (const one of Array.isArray(value) ? value : [value]) data.append(key, one);
  }
  return data;
}

function fail(status: number, problem: Record<string, unknown> = {}) {
  api.answer = async () => {
    throw new ApiError(status, problem);
  };
}

beforeEach(() => {
  api.patched.length = 0;
  api.revalidated.length = 0;
  api.answer = async () => ({});
});

describe('each section sends all the fields of its own and none of another’s', () => {
  it('Edit profile: the sentence and the interests', async () => {
    const state = await profileSectionAction(
      idle,
      form({ bio: '  Hola  ', interests: ['music', 'music', 'travel', 'nonsense'] }),
    );
    expect(state.status).toBe('success');
    expect(api.patched).toEqual([{ bio: 'Hola', interests: ['music', 'travel'] }]);
  });

  it('Edit profile: a line break counts one, so 160 characters with a break are kept, and as LF', async () => {
    const typed = `${'a'.repeat(79)}\r\n${'b'.repeat(80)}`;
    expect(typed.length).toBe(161);
    const state = await profileSectionAction(idle, form({ bio: typed }));
    expect(state.status).toBe('success');
    expect(api.patched).toEqual([{ bio: `${'a'.repeat(79)}\n${'b'.repeat(80)}`, interests: [] }]);
  });

  it('Edit profile: an empty sentence clears it (null), and no interests is an empty list', async () => {
    await profileSectionAction(idle, form({ bio: '   ' }));
    expect(api.patched).toEqual([{ bio: null, interests: [] }]);
  });

  it('What I look for: who, the age range whole, and the country box', async () => {
    await searchSectionAction(
      idle,
      form({ seeking: ['WOMAN', 'WOMAN', 'XX'], ageMin: '25', ageMax: '40', sameCountry: 'on' }),
    );
    expect(api.patched).toEqual([
      { seeking: ['WOMAN'], ageMin: 25, ageMax: 40, sameCountry: true },
    ]);
  });

  it('What I look for: nobody ticked is an empty list (anyone) and the unticked box is false', async () => {
    await searchSectionAction(idle, form({ ageMin: '18', ageMax: '99' }));
    expect(api.patched).toEqual([{ seeking: [], ageMin: 18, ageMax: 99, sameCountry: false }]);
  });

  it('Privacy and Notifications: their one switch each, false when unticked', async () => {
    await privacySectionAction(idle, form({ blurPhotos: 'on' }));
    await privacySectionAction(idle, form());
    await notificationsSectionAction(idle, form({ emailAlerts: 'on' }));
    await notificationsSectionAction(idle, form());
    expect(api.patched).toEqual([
      { blurPhotos: true },
      { blurPhotos: false },
      { emailAlerts: true },
      { emailAlerts: false },
    ]);
  });

  it('Privacy: the archive switch is sent with the blur one when the page carried it, and false when unticked', async () => {
    await privacySectionAction(
      idle,
      form({ blurPhotos: 'on', keepArchiveShown: '1', keepArchive: 'on' }),
    );
    await privacySectionAction(idle, form({ keepArchiveShown: '1' }));
    expect(api.patched).toEqual([
      { blurPhotos: true, keepArchive: true },
      { blurPhotos: false, keepArchive: false },
    ]);
  });

  it('Privacy: a page loaded before the switch existed (no marker) never turns the archive off by leaving it out', async () => {
    await privacySectionAction(idle, form({ blurPhotos: 'on' }));
    await privacySectionAction(idle, form({ keepArchive: 'on' }));
    expect(api.patched).toEqual([{ blurPhotos: true }, { blurPhotos: false }]);
    for (const body of api.patched as Record<string, unknown>[]) {
      expect(body).not.toHaveProperty('keepArchive');
    }
  });

  it('never sends the account’s fields, whatever the form carries', async () => {
    await profileSectionAction(
      idle,
      form({ bio: 'x', gender: 'MAN', country: 'ES', username: 'x', age: '30', nickname: 'x' }),
    );
    await searchSectionAction(
      idle,
      form({ ageMin: '18', ageMax: '99', gender: 'MAN', country: 'ES' }),
    );
    for (const body of api.patched as Record<string, unknown>[]) {
      for (const field of ['gender', 'country', 'username', 'nickname', 'age']) {
        expect(body).not.toHaveProperty(field);
      }
    }
  });

  it('refreshes the home, its sections and the card with the layout', async () => {
    await privacySectionAction(idle, form());
    expect(api.revalidated).toEqual([['/es/swipe/me', 'layout']]);
  });
});

describe('what is wrong is said on the field, and what was typed comes back', () => {
  it('refuses ages that are not whole numbers from 18 to 99, or are in the wrong order, before asking', async () => {
    for (const [ageMin, ageMax] of [
      ['17', '40'],
      ['18', '100'],
      ['abc', '40'],
      ['', '40'],
      ['30', '20'],
      ['18.5', '40'],
    ]) {
      const state = await searchSectionAction(idle, form({ ageMin, ageMax }));
      expect(state.status, `${ageMin}-${ageMax}`).toBe('error');
      expect(state.fieldErrors?.ageMin ?? state.fieldErrors?.ageMax).toBe(
        'Swipe.me.save.errors.ages',
      );
      expect(state.values).toMatchObject({ ageMin, ageMax });
    }
    expect(api.patched).toEqual([]);
  });

  it('refuses more than five interests, or a sentence over 160 characters, before asking', async () => {
    const six = ['music', 'travel', 'chat', 'friends', 'flirting', 'movies'];
    const many = await profileSectionAction(idle, form({ bio: 'x', interests: six }));
    expect(many.fieldErrors?.interests).toBe('Swipe.me.save.errors.interests:5');
    expect(many.values?.interests).toBe(six.join('\n'));
    const long = await profileSectionAction(idle, form({ bio: 'x'.repeat(161) }));
    expect(long.fieldErrors?.bio).toBe('Swipe.me.save.errors.bio');
    expect(api.patched).toEqual([]);
  });

  it('puts the API’s refusal of a field (its path) on that field, and keeps the values', async () => {
    fail(400, { errors: [{ path: 'sameCountry', message: 'Choose your country first' }] });
    const state = await searchSectionAction(
      idle,
      form({ ageMin: '20', ageMax: '30', sameCountry: 'on', seeking: ['MAN'] }),
    );
    expect(state).toMatchObject({
      status: 'error',
      fieldErrors: { sameCountry: 'Swipe.me.save.errors.sameCountry:5' },
      values: { ageMin: '20', ageMax: '30', sameCountry: 'on', seeking: 'MAN' },
    });
    // The API's own English words are never shown.
    expect(JSON.stringify(state)).not.toContain('Choose your country first');
  });

  it('says NOW_ACTIVE in plain words, writes nothing and keeps what was typed', async () => {
    fail(409, { code: 'NOW_ACTIVE', detail: 'Stop Now first: your filters cannot change' });
    const state = await searchSectionAction(
      idle,
      form({ ageMin: '22', ageMax: '33', seeking: ['WOMAN'] }),
    );
    expect(state).toMatchObject({
      status: 'error',
      message: 'Swipe.me.save.nowActive',
      values: { ageMin: '22', ageMax: '33', seeking: 'WOMAN' },
    });
    expect(api.revalidated).toEqual([]);
  });

  it('says to try again in a few minutes when the API has no PATCH (HTTP 404, 405)', async () => {
    for (const status of [404, 405]) {
      fail(status);
      const state = await privacySectionAction(idle, form({ blurPhotos: 'on' }));
      expect(state).toMatchObject({
        status: 'error',
        message: 'Swipe.me.save.tryLater',
        values: { blurPhotos: 'on' },
      });
    }
  });

  it('says the general error for anything else (the API down, a 403, a path nobody knows)', async () => {
    for (const [status, problem] of [
      [503, {}],
      [403, {}],
      [400, { errors: [{ path: 'whatever', message: 'x' }] }],
    ] as const) {
      fail(status, problem);
      const state = await notificationsSectionAction(idle, form({ emailAlerts: 'on' }));
      expect(state).toMatchObject({ status: 'error', message: 'Swipe.me.save.error' });
    }
  });
});

describe('a photo is deleted and everything under My profile is refreshed', () => {
  it('refreshes the home with its layout', async () => {
    const id = '0b1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5b';
    const state = await deletePhotoAction('es', id, idle, new FormData());
    expect(state.status).toBe('success');
    expect(api.revalidated).toEqual([['/es/swipe/me', 'layout']]);
  });
});
