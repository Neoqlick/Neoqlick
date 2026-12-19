import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { blockViewerAction, deleteFlashAction, listMineAction } from './actions';

class Redirected extends Error {}

const api = vi.hoisted(() => ({
  answer: (async () => ({})) as () => Promise<unknown>,
  calls: [] as unknown[][],
  revalidated: [] as string[],
  completion: [] as string[],
  mine: [] as unknown,
}));
vi.mock('@/lib/api/swipe-social', () => ({
  listMyFlashes: async () => {
    if (api.mine instanceof Error) throw api.mine;
    return api.mine;
  },
  deleteFlash: async (...args: unknown[]) => {
    api.calls.push(['delete', ...args]);
    return api.answer();
  },
  blockFlashViewer: async (...args: unknown[]) => {
    api.calls.push(['block', ...args]);
    return api.answer();
  },
}));
vi.mock('next/cache', () => ({
  revalidatePath: (path: string) => api.revalidated.push(path),
}));
vi.mock('@/lib/account-complete', () => ({
  redirectToCompletion: (locale: string, app: string) => {
    api.completion.push(`${locale} ${app}`);
    throw new Redirected();
  },
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async ({ namespace }: { namespace: string }) => {
    return (key: string) => `${namespace}.${key}`;
  },
}));

const FLASH = '0b1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5b';
const VIEWER = 'abcdef0123456789abcdef01';

function fail(status: number, detail?: string, code?: string) {
  api.answer = async () => {
    throw new ApiError(status, { status, detail, code });
  };
}

beforeEach(() => {
  api.answer = async () => ({});
  api.calls = [];
  api.revalidated = [];
  api.completion = [];
});

describe('my Flashes after a lost answer', () => {
  it('gives the composer only the id and the end of each Flash', async () => {
    api.mine = [{ id: FLASH, expiresAt: '2026-12-20T10:00:00.000Z', ref: 'r', views: 3 }];
    expect(await listMineAction()).toEqual([{ id: FLASH, expiresAt: '2026-12-20T10:00:00.000Z' }]);
  });

  it('answers null when the API cannot be read, never an empty list', async () => {
    api.mine = new Error('down');
    expect(await listMineAction()).toBeNull();
  });
});

describe('ending a Flash', () => {
  const end = (id = FLASH) => deleteFlashAction('es', id, { status: 'idle' }, new FormData());

  it('calls the API with the id and refreshes the page', async () => {
    expect(await end()).toEqual({ status: 'success', message: 'Swipe.flash.mine.deleted' });
    expect(api.calls).toEqual([['delete', FLASH]]);
    expect(api.revalidated).toEqual(['/es/swipe/my-flashes']);
  });

  it('asks nothing of the API for an id that is not one', async () => {
    expect(await end('../../etc')).toMatchObject({
      status: 'error',
      message: 'Swipe.flash.mine.deleteError',
    });
    expect(api.calls).toEqual([]);
  });

  it.each([404, 429, 503])('says it could not when the API answers %i', async (status) => {
    fail(status);
    expect(await end()).toMatchObject({ status: 'error', message: 'Swipe.flash.mine.deleteError' });
    expect(api.revalidated).toEqual([]);
  });
});

describe('blocking a person of the list', () => {
  const block = (flash = FLASH, viewer = VIEWER) =>
    blockViewerAction('en', flash, viewer, { status: 'idle' }, new FormData());

  it('sends the Flash and the reference of the person, never a name or an account', async () => {
    expect(await block()).toEqual({ status: 'success' });
    expect(api.calls).toEqual([['block', FLASH, VIEWER]]);
    expect(api.revalidated).toEqual(['/en/swipe/my-flashes']);
  });

  it('normalises a tampered locale before revalidating or redirecting', async () => {
    const evil = '//evil.test?' as 'en';
    await deleteFlashAction(evil, FLASH, { status: 'idle' }, new FormData());
    await blockViewerAction(evil, FLASH, VIEWER, { status: 'idle' }, new FormData());
    expect(api.revalidated).toEqual(['/en/swipe/my-flashes', '/en/swipe/my-flashes']);
  });

  it.each([
    ['a Flash that is not an id', 'nope', VIEWER],
    ['a reference that is not 24 hex', FLASH, 'ana_88'],
    ['a reference in capitals', FLASH, VIEWER.toUpperCase()],
  ])('asks nothing of the API with %s', async (_name, flash, viewer) => {
    expect(await block(flash, viewer)).toMatchObject({ status: 'error' });
    expect(api.calls).toEqual([]);
  });

  it('says it could not when the API refuses', async () => {
    fail(404);
    expect(await block()).toMatchObject({
      status: 'error',
      message: 'Swipe.flash.viewers.blockError',
    });
  });
});
