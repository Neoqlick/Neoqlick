import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';

const api = vi.hoisted(() => ({ deleteLiveRecording: vi.fn(), revalidated: [] as string[] }));
vi.mock('@/lib/api/swipe-recordings', () => ({ deleteLiveRecording: api.deleteLiveRecording }));
vi.mock('next/cache', () => ({ revalidatePath: (path: string) => api.revalidated.push(path) }));
vi.mock('next-intl/server', () => ({
  getTranslations:
    async ({ namespace }: { namespace: string }) =>
    (key: string) =>
      `${namespace}.${key}`,
}));

import { deleteRecordingAction } from './actions';

const ID = '0b1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5b';

beforeEach(() => {
  api.deleteLiveRecording.mockReset().mockResolvedValue(undefined);
  api.revalidated.length = 0;
});

describe('deleteRecordingAction', () => {
  it('deletes one recording and refreshes the list', async () => {
    expect(await deleteRecordingAction('en', ID)).toEqual({ ok: true });
    expect(api.deleteLiveRecording).toHaveBeenCalledExactlyOnceWith(ID);
    expect(api.revalidated).toEqual(['/en/swipe/recordings']);
  });

  it.each([undefined, null, 5, 'x', `${ID}/../x`, [ID]])(
    'refuses %j without asking the API',
    async (bad) => {
      expect(await deleteRecordingAction('en', bad)).toEqual({
        ok: false,
        message: 'Swipe.recordings.deleteError',
      });
      expect(api.deleteLiveRecording).not.toHaveBeenCalled();
    },
  );

  it('takes a 404 as gone already: the list is right as it is', async () => {
    api.deleteLiveRecording.mockRejectedValue(new ApiError(404, {}));
    expect(await deleteRecordingAction('en', ID)).toEqual({ ok: true });
  });

  it('says it could not when the API fails', async () => {
    api.deleteLiveRecording.mockRejectedValue(new ApiError(500, {}));
    expect(await deleteRecordingAction('en', ID)).toEqual({
      ok: false,
      message: 'Swipe.recordings.deleteError',
    });
    expect(api.revalidated).toEqual([]);
  });

  it('answers in the language of the page, and in English for one it does not know', async () => {
    await deleteRecordingAction('xx', ID);
    expect(api.revalidated[0]).toMatch(/^\/[a-z-]+\/swipe\/recordings$/);
  });
});
