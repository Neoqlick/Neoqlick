import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import {
  liveScheduleRemoveAction,
  photoAction,
  recordingModAction,
  takedownAction,
} from './actions';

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
    deleteAdminLiveSchedule: vi.fn(call),
    releaseRecording: vi.fn(call),
    deleteRecording: vi.fn(call),
  };
});
vi.mock('@/lib/api/swipe-social', async (original) => ({
  ...(await original<object>()),
  deleteAdminLiveSchedule: api.deleteAdminLiveSchedule,
}));
vi.mock('@/lib/api/swipe-recordings', () => ({
  releaseAdminLiveRecording: api.releaseRecording,
  deleteAdminLiveRecording: api.deleteRecording,
}));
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
    ['PHOTO_DELETED', 'deleted'],
    ['PHOTO_CASE_OPEN', 'case'],
    ['PHOTO_CHANGED', 'changed'],
    [undefined, 'changed'],
  ])('publishing says its own plain text for %s, whatever the detail says', async (code, key) => {
    api.state.fail = new ApiError(409, { detail: 'deleted reports', code });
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

describe('removing a scheduled Live from the team’s screen', () => {
  it('asks the API to delete that one and says it is done', async () => {
    expect(await liveScheduleRemoveAction('en', 'sched-1', init, new FormData())).toEqual({
      status: 'success',
      message: 'AdminSwipe.done',
    });
    expect(api.deleteAdminLiveSchedule).toHaveBeenCalledWith('sched-1');
  });

  it('shows the API’s refusal, not a success', async () => {
    api.state.fail = new ApiError(403, { detail: 'Forbidden thing' });
    expect(await liveScheduleRemoveAction('en', 'sched-1', init, new FormData())).toMatchObject({
      status: 'error',
      message: 'Forbidden thing',
    });
  });
});

describe('a held recording of a Live', () => {
  beforeEach(() => {
    api.releaseRecording.mockClear();
    api.deleteRecording.mockClear();
  });

  it('is released by the one decision and deleted by the other, never both', async () => {
    expect(await recordingModAction('en', PHOTO, init, form('release'))).toMatchObject({
      status: 'success',
    });
    expect(api.releaseRecording).toHaveBeenCalledExactlyOnceWith(PHOTO);
    expect(api.deleteRecording).not.toHaveBeenCalled();
    await recordingModAction('en', PHOTO, init, form('delete'));
    expect(api.deleteRecording).toHaveBeenCalledExactlyOnceWith(PHOTO);
    expect(api.releaseRecording).toHaveBeenCalledTimes(1);
  });

  it('does nothing for a decision it does not know', async () => {
    const answer = await recordingModAction('en', PHOTO, init, form('keep'));
    expect(answer).toMatchObject({ status: 'error' });
    expect(api.releaseRecording).not.toHaveBeenCalled();
    expect(api.deleteRecording).not.toHaveBeenCalled();
  });

  it('says it when the API refuses', async () => {
    api.state.fail = new ApiError(404, { detail: 'gone' });
    expect(await recordingModAction('en', PHOTO, init, form('delete'))).toMatchObject({
      status: 'error',
    });
  });
});
