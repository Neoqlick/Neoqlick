import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  deleteArchived: vi.fn(),
  deleteWholeArchiveStep: vi.fn(),
  revalidated: [] as string[],
}));
vi.mock('@/lib/api/swipe-highlights', () => ({
  deleteArchived: api.deleteArchived,
  deleteWholeArchiveStep: api.deleteWholeArchiveStep,
}));
vi.mock('next/cache', () => ({
  revalidatePath: (path: string) => api.revalidated.push(path),
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async ({ namespace }: { namespace: string }) => {
    return (key: string) => `${namespace}.${key}`;
  },
}));

import { deleteArchivedAction, deleteWholeArchiveAction } from './actions';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

beforeEach(() => {
  api.deleteArchived.mockReset();
  api.deleteWholeArchiveStep.mockReset();
  api.revalidated.length = 0;
});

describe('deleteArchivedAction', () => {
  it('deletes the chosen Flashes in one call (each once) and refreshes the archive and the profile', async () => {
    api.deleteArchived.mockResolvedValue({ deleted: 2 });
    expect(await deleteArchivedAction('en', [id(1), id(2), id(1)])).toEqual({
      ok: true,
      deleted: 2,
      more: false,
    });
    expect(api.deleteArchived).toHaveBeenCalledWith([id(1), id(2)]);
    expect(api.revalidated).toEqual(['/en/swipe/archive', '/en/swipe/me']);
  });

  it('refuses none and a malformed id without asking the API', async () => {
    const failure = { ok: false, message: 'Swipe.archive.deleteError' };
    expect(await deleteArchivedAction('en', [])).toEqual(failure);
    expect(await deleteArchivedAction('en', ['nope'])).toEqual(failure);
    expect(api.deleteArchived).not.toHaveBeenCalled();
  });

  it('sends a selection past what one request takes (50) in several, and adds up what went', async () => {
    api.deleteArchived.mockImplementation(async (ids: string[]) => ({ deleted: ids.length }));
    const ids = Array.from({ length: 120 }, (_, n) => id(n));
    expect(await deleteArchivedAction('en', ids)).toEqual({ ok: true, deleted: 120, more: false });
    expect(api.deleteArchived.mock.calls.map((call) => (call[0] as string[]).length)).toEqual([
      50, 50, 20,
    ]);
  });

  it('says a failure of a later run, and still refreshes what the first ones deleted', async () => {
    api.deleteArchived.mockResolvedValueOnce({ deleted: 50 }).mockRejectedValueOnce(new Error('x'));
    const result = await deleteArchivedAction(
      'en',
      Array.from({ length: 60 }, (_, n) => id(n)),
    );
    expect(result).toEqual({ ok: false, message: 'Swipe.archive.deleteError' });
    expect(api.revalidated).toEqual(['/en/swipe/archive', '/en/swipe/me']);
  });

  it('returns the error, never a throw, for anything that is not an array of ids', async () => {
    const failure = { ok: false, message: 'Swipe.archive.deleteError' };
    for (const ids of [undefined, null, 'x', 5, {}, [1], [null], [{}]] as never[]) {
      expect(await deleteArchivedAction('en', ids), JSON.stringify(ids)).toEqual(failure);
    }
    expect(api.deleteArchived).not.toHaveBeenCalled();
  });

  it('says a failure and refreshes nothing', async () => {
    api.deleteArchived.mockRejectedValue(new Error('down'));
    expect(await deleteArchivedAction('en', [id(1)])).toEqual({
      ok: false,
      message: 'Swipe.archive.deleteError',
    });
    expect(api.revalidated).toEqual([]);
  });
});

describe('deleteWholeArchiveAction: one step of the loop', () => {
  it('answers how many went and whether there is more, for the page to ask again', async () => {
    api.deleteWholeArchiveStep.mockResolvedValueOnce({ deleted: 200, more: true });
    expect(await deleteWholeArchiveAction('en')).toEqual({ ok: true, deleted: 200, more: true });
    api.deleteWholeArchiveStep.mockResolvedValueOnce({ deleted: 5, more: false });
    expect(await deleteWholeArchiveAction('es')).toEqual({ ok: true, deleted: 5, more: false });
    expect(api.revalidated).toEqual([
      '/en/swipe/archive',
      '/en/swipe/me',
      '/es/swipe/archive',
      '/es/swipe/me',
    ]);
  });

  it('says a failure (the 5 a minute included) and stops', async () => {
    api.deleteWholeArchiveStep.mockRejectedValue(new Error('429'));
    expect(await deleteWholeArchiveAction('en')).toEqual({
      ok: false,
      message: 'Swipe.archive.deleteError',
    });
  });
});
