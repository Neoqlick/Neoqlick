import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { voteAction } from './actions';

// A plain function, not `vi.fn`: Vitest would report the rejections it records as unhandled.
const api = vi.hoisted(() => ({
  answer: (async () => ({})) as () => Promise<unknown>,
  voteSwipe: async () => api.answer(),
}));
vi.mock('@/lib/api/swipe', async (original) => ({
  ...(await original<object>()),
  voteSwipe: api.voteSwipe,
}));
vi.mock('@/lib/auth/session', () => ({ getCurrentUser: async () => ({ id: 'u1' }) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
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
