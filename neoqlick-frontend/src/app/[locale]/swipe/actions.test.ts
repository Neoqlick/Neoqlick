import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { SWIPE_TERMS_VERSION } from '@/lib/swipe-terms';
import { onboardAction, uploadPhotoAction, voteAction } from './actions';

// A plain function, not `vi.fn`: Vitest would report the rejections it records as unhandled.
const api = vi.hoisted(() => ({
  answer: (async () => ({})) as () => Promise<unknown>,
  voteSwipe: async () => api.answer(),
  uploadSwipePhoto: async () => api.answer(),
  onboardSwipe: async (input: unknown) => {
    api.onboarded.push(input);
    return api.answer();
  },
  onboarded: [] as unknown[],
}));
vi.mock('@/lib/api/swipe', async (original) => ({
  ...(await original<object>()),
  voteSwipe: api.voteSwipe,
  uploadSwipePhoto: api.uploadSwipePhoto,
  onboardSwipe: api.onboardSwipe,
}));
vi.mock('@/lib/auth/session', () => ({ getCurrentUser: async () => ({ id: 'u1' }) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next-intl/server', () => ({
  getTranslations: async ({ namespace }: { namespace: string }) => {
    return (key: string) => `${namespace}.${key}`;
  },
}));

const PHOTO = '0b1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5b';

/** The API answers with this status. */
function fail(status: number) {
  api.answer = async () => {
    throw new ApiError(status);
  };
}

describe('voting on the person whose photo is on screen', () => {
  it('passes on `recorded`, which says whether the vote counted', async () => {
    api.answer = async () => ({ match: null, recorded: false });
    expect(await voteAction(PHOTO, true)).toEqual({ ok: true, match: null, recorded: false });
    api.answer = async () => ({ match: null });
    expect(await voteAction(PHOTO, true)).toMatchObject({ ok: true, recorded: undefined });
  });

  it.each([
    [404, { ok: false, noLovesLeft: false, gone: true }],
    [429, { ok: false, noLovesLeft: true, gone: false }],
    [502, { ok: false, noLovesLeft: false, gone: false }],
  ])('answers an API status %i as %j (404 gone, 429 no love left)', async (status, expected) => {
    fail(status);
    expect(await voteAction(PHOTO, true, true)).toEqual(expected);
  });
});

describe('uploading when the API answers 403', () => {
  const upload = () => {
    const data = new FormData();
    data.set('file', new File(['x'], 'a.webp', { type: 'image/webp' }));
    data.set('consent', 'on');
    return uploadPhotoAction('en', data);
  };

  it('says one neutral text, never a reason', async () => {
    api.answer = async () => {
      throw new ApiError(403, { detail: 'You cannot add photos right now' });
    };
    expect(await upload()).toEqual({ ok: false, message: 'Swipe.upload.cannotAdd' });
  });

  it('says the same text to an API from before the change (it asked for the verification)', async () => {
    api.answer = async () => {
      throw new ApiError(403, { detail: 'Your verification photo must be approved first' });
    };
    expect(await upload()).toEqual({ ok: false, message: 'Swipe.upload.cannotAdd' });
  });
});

describe('uploading when the API answers 409', () => {
  const upload = () => {
    const data = new FormData();
    data.set('file', new File(['x'], 'a.webp', { type: 'image/webp' }));
    data.set('consent', 'on');
    return uploadPhotoAction('en', data);
  };

  it('does not say "maximum of photos" when the rules are what changed', async () => {
    api.answer = async () => {
      throw new ApiError(409, { detail: 'Confirm your age and accept the rules first' });
    };
    expect(await upload()).toEqual({ ok: false, message: 'Swipe.upload.rulesChanged' });
  });

  it('says the gallery is full for any other 409', async () => {
    api.answer = async () => {
      throw new ApiError(409, { detail: 'You have the maximum of photos' });
    };
    expect(await upload()).toEqual({ ok: false, message: 'Swipe.upload.tooMany' });
  });
});

describe('accepting the rules', () => {
  const accept = (version: string) => {
    const data = new FormData();
    data.set('locale', 'en');
    data.set('acceptTerms', 'on');
    data.set('consentSpecialData', 'on');
    data.set('termsVersion', version);
    return onboardAction({ status: 'idle' } as never, data);
  };

  it("sends the website's own version", async () => {
    api.onboarded.length = 0;
    api.answer = async () => ({});
    expect(await accept(SWIPE_TERMS_VERSION)).toEqual({ status: 'success' });
    expect(api.onboarded).toEqual([
      { acceptTerms: true, consentSpecialData: true, termsVersion: SWIPE_TERMS_VERSION },
    ]);
  });

  it('refuses a page loaded before the change: it showed other rules, and the API is not asked', async () => {
    api.onboarded.length = 0;
    expect(await accept('2026-11-30.1')).toEqual({
      status: 'error',
      message: 'Swipe.onboarding.rulesChanged',
    });
    expect(api.onboarded).toEqual([]);
  });

  it('says to try again in a few minutes when an old API answers 409', async () => {
    api.answer = async () => {
      throw new ApiError(409, { detail: 'Confirm your age and accept the rules first' });
    };
    expect(await accept(SWIPE_TERMS_VERSION)).toEqual({
      status: 'error',
      message: 'Swipe.onboarding.tryAgain',
    });
  });
});
