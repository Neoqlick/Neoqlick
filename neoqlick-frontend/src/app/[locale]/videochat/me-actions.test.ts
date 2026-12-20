import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import * as actions from './me-actions';
import {
  notificationsSectionAction,
  privacySectionAction,
  profileSectionAction,
  searchSectionAction,
  unblockAction,
  sendVerificationAction,
  withdrawVerificationAction,
} from './me-actions';

const api = vi.hoisted(() => ({
  patched: [] as unknown[],
  answer: (async () => ({})) as () => Promise<unknown>,
  revalidated: [] as unknown[][],
}));
vi.mock('@/lib/api/videochat', async (original) => ({
  ...(await original<object>()),
  patchVideochatProfile: async (body: unknown) => {
    api.patched.push(body);
    return api.answer();
  },
}));
vi.mock('@/lib/api/adult', () => ({
  unblockAdult: async () => api.answer(),
  uploadAdultVerification: async () => api.answer(),
  withdrawMyAdultVerification: async () => api.answer(),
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
const SAVE = 'Videochat.me.save';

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
  it('Edit profile: the language and the interests of both groups, once each', async () => {
    const state = await profileSectionAction(
      idle,
      form({ language: 'es', interests: ['music', 'music', 'spicy', 'nonsense'] }),
    );
    expect(state).toEqual({ status: 'success', message: `${SAVE}.savedRoom` });
    expect(api.patched).toEqual([{ language: 'es', interests: ['music', 'spicy'] }]);
  });

  it('Edit profile: no language clears it (null), and no interests is an empty list', async () => {
    await profileSectionAction(idle, form({ language: '' }));
    await profileSectionAction(idle, form());
    expect(api.patched).toEqual([
      { language: null, interests: [] },
      { language: null, interests: [] },
    ]);
  });

  it('What I look for: who and the two boxes, false when unticked', async () => {
    await searchSectionAction(
      idle,
      form({ seeking: ['MAN', 'WOMAN', 'WOMAN', 'XX'], sameCountryOnly: 'on' }),
    );
    await searchSectionAction(idle, form({ sameLanguageOnly: 'on' }));
    expect(api.patched).toEqual([
      { seeking: ['WOMAN', 'MAN'], sameCountryOnly: true, sameLanguageOnly: false },
      { seeking: [], sameCountryOnly: false, sameLanguageOnly: true },
    ]);
  });

  it('Privacy: whether the name is shown, never a name', async () => {
    await privacySectionAction(idle, form({ showName: 'on', nickname: 'someone_else' }));
    await privacySectionAction(idle, form());
    expect(api.patched).toEqual([{ showName: true }, { showName: false }]);
  });

  it('Notifications: the peak alerts, which do not wait for the room', async () => {
    const on = await notificationsSectionAction(idle, form({ peakAlerts: 'on' }));
    const off = await notificationsSectionAction(idle, form());
    expect(api.patched).toEqual([{ peakAlerts: true }, { peakAlerts: false }]);
    expect([on.message, off.message]).toEqual([`${SAVE}.saved`, `${SAVE}.saved`]);
  });

  it('never sends the account’s fields, whatever the form carries', async () => {
    const extra = { gender: 'MAN', country: 'ES', username: 'x', age: '30', nickname: 'x' };
    for (const action of [
      profileSectionAction,
      searchSectionAction,
      privacySectionAction,
      notificationsSectionAction,
    ]) {
      await action(idle, form(extra));
    }
    expect(api.patched).toHaveLength(4);
    for (const body of api.patched as Record<string, unknown>[]) {
      for (const field of Object.keys(extra)) expect(body).not.toHaveProperty(field);
    }
  });

  it('refreshes the home, its sections and the card with the layout, and only when saved', async () => {
    await privacySectionAction(idle, form());
    expect(api.revalidated).toEqual([['/es/videochat/me', 'layout']]);
    fail(500);
    await privacySectionAction(idle, form());
    expect(api.revalidated).toHaveLength(1);
  });

  it('has no action of the old page left', () => {
    expect(Object.keys(actions).toSorted()).toEqual([
      'notificationsSectionAction',
      'privacySectionAction',
      'profileSectionAction',
      'searchSectionAction',
      'sendVerificationAction',
      'unblockAction',
      'withdrawVerificationAction',
    ]);
  });
});

describe('what is wrong is said on the field, and what was chosen comes back', () => {
  it('refuses more than five interests of both groups together, or a language not in the list, before asking', async () => {
    const six = ['music', 'travel', 'chat', 'friends', 'spicy', 'bdsm'];
    const many = await profileSectionAction(idle, form({ language: 'es', interests: six }));
    expect(many.fieldErrors).toEqual({ interests: `${SAVE}.errors.interests:5` });
    expect(many.values).toMatchObject({ interests: six.join('\n'), language: 'es' });
    const wrong = await profileSectionAction(idle, form({ language: 'xx' }));
    expect(wrong.fieldErrors).toEqual({ language: `${SAVE}.errors.language` });
    expect(api.patched).toEqual([]);
  });

  it.each(['sameCountryOnly', 'sameLanguageOnly'])(
    'puts the API’s refusal of %s (its path) on that box, and keeps the choices',
    async (path) => {
      fail(400, { errors: [{ path, message: 'Choose it first' }] });
      const state = await searchSectionAction(idle, form({ seeking: ['MAN'], [path]: 'on' }));
      expect(state).toEqual({
        status: 'error',
        fieldErrors: { [path]: `${SAVE}.errors.${path}:5` },
        values: { seeking: 'MAN', [path]: 'on' },
      });
      expect(JSON.stringify(state)).not.toContain('Choose it first');
    },
  );

  it('says on the switch that an account without a username has no name to show', async () => {
    fail(409, { detail: 'Your account has no username yet' });
    const state = await privacySectionAction(idle, form({ showName: 'on' }));
    expect(state).toEqual({
      status: 'error',
      fieldErrors: { showName: `${SAVE}.errors.showName` },
      values: { showName: 'on' },
    });
  });

  it('says to try again in a few minutes when the API has no PATCH (HTTP 404, 405), and sends nothing else', async () => {
    for (const status of [404, 405]) {
      fail(status);
      const state = await privacySectionAction(idle, form({ showName: 'on' }));
      expect(state).toEqual({
        status: 'error',
        message: `${SAVE}.tryLater`,
        values: { showName: 'on' },
      });
    }
    expect(api.patched).toHaveLength(2);
  });

  it('says the general error for anything else (down, 403, no profile, a path nobody knows)', async () => {
    for (const [status, problem] of [
      [503, {}],
      [403, {}],
      [409, { detail: 'Confirm your age and accept the rules first' }],
      [409, { code: 'NOW_ACTIVE' }],
      [400, { errors: [{ path: 'whatever', message: 'x' }] }],
    ] as const) {
      fail(status, problem);
      const state = await notificationsSectionAction(idle, form({ peakAlerts: 'on' }));
      expect(state).toEqual({
        status: 'error',
        message: `${SAVE}.error`,
        values: { peakAlerts: 'on' },
      });
    }
  });
});

describe('the verification photo and the blocks', () => {
  function photo(): FormData {
    const data = new FormData();
    data.set('file', new File([new Uint8Array(4)], 'me.webp', { type: 'image/webp' }));
    data.set('consent', 'on');
    return data;
  }
  const send = () => sendVerificationAction('es', photo());

  it('refreshes My profile when the photo was sent, withdrawn or a block lifted', async () => {
    expect(await send()).toEqual({ ok: true });
    expect(await withdrawVerificationAction('es')).toEqual({ ok: true });
    expect((await unblockAction('es', 'ref', idle, new FormData())).status).toBe('success');
    expect(api.revalidated).toEqual([
      ['/es/videochat/me', 'layout'],
      ['/es/videochat/me', 'layout'],
      ['/es/videochat/me', 'layout'],
    ]);
  });

  it('says the refusals of the shared verification texts', async () => {
    fail(409, { detail: 'Confirm your age and accept the rules first' });
    expect(await send()).toEqual({ ok: false, message: 'Verification.errors.rulesFirst' });
    fail(409, { detail: 'Your verification photo is waiting for the team' });
    expect(await send()).toEqual({ ok: false, message: 'Verification.errors.conflict' });
    fail(403);
    expect(await send()).toEqual({ ok: false, message: 'Verification.errors.notAllowed' });
  });
});
