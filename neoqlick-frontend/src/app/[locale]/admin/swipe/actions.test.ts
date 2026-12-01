import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { photoAction, takedownAction } from './actions';

const api = vi.hoisted(() => {
  const state = { fail: null as unknown };
  const call = async () => {
    if (state.fail) throw state.fail;
  };
  return {
    state,
    approveSwipePhoto: call,
    hideSwipePhoto: call,
    rejectSwipePhoto: call,
    decideSwipeTakedown: call,
  };
});
vi.mock('@/lib/api/swipe', async (original) => ({ ...(await original<object>()), ...api }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
// The text is the key, so a test sees which of them was chosen.
vi.mock('next-intl/server', () => ({
  getTranslations: async ({ namespace }: { namespace: string }) => {
    return (key: string) => `${namespace}.${key}`;
  },
}));

const PHOTO = '0b1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5b';
const form = (decision: string) => {
  const data = new FormData();
  data.set('decision', decision);
  return data;
};
const init = { status: 'idle' } as never;

beforeEach(() => {
  api.state.fail = null;
});

describe('a photo decision the API refuses with 409', () => {
  it.each([
    ['Its owner deleted this photo', 'deleted'],
    ['Decide the reports and removal requests about it first', 'case'],
    ['The photo changed meanwhile: look at it again', 'changed'],
  ])('publishing says its own plain text for "%s"', async (detail, key) => {
    api.state.fail = new ApiError(409, { detail });
    expect(await photoAction('en', PHOTO, init, form('approve'))).toEqual({
      status: 'error',
      message: `AdminSwipe.conflicts.${key}`,
    });
  });

  it('hiding and rejecting say it too', async () => {
    api.state.fail = new ApiError(409, { detail: 'Only live photos can be hidden' });
    for (const decision of ['hide', 'reject']) {
      expect(await photoAction('en', PHOTO, init, form(decision))).toMatchObject({
        message: 'AdminSwipe.conflicts.changed',
      });
    }
  });

  it('shows the API text for any other 4xx, not a conflict text', async () => {
    api.state.fail = new ApiError(403, { detail: 'Forbidden thing' });
    expect(await photoAction('en', PHOTO, init, form('approve'))).toMatchObject({
      message: 'Forbidden thing',
    });
  });

  it('is a success when the API accepts it', async () => {
    expect(await photoAction('en', PHOTO, init, form('approve'))).toMatchObject({
      status: 'success',
    });
  });

  it('leaves the 409s of other decisions as the API says them', async () => {
    api.state.fail = new ApiError(409, { detail: 'Some other conflict' });
    expect(await takedownAction('en', PHOTO, init, form('remove'))).toMatchObject({
      message: 'Some other conflict',
    });
  });
});
