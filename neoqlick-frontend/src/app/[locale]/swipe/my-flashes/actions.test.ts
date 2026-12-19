import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { blockViewerAction, deleteFlashAction, publishFlashAction } from './actions';

class Redirected extends Error {}

const api = vi.hoisted(() => ({
  answer: (async () => ({})) as () => Promise<unknown>,
  calls: [] as unknown[][],
  revalidated: [] as string[],
  completion: [] as string[],
}));
vi.mock('@/lib/api/swipe-social', () => ({
  publishFlash: async (...args: unknown[]) => {
    api.calls.push(['publish', ...args]);
    return api.answer();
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

function form(fields: Record<string, string | File | null> = {}): FormData {
  const data = new FormData();
  const all = {
    file: new File(['x'], 'flash.jpg', { type: 'image/jpeg' }),
    viewMode: 'WINDOW',
    audience: 'DECK',
    ...fields,
  };
  for (const [key, value] of Object.entries(all)) if (value !== null) data.set(key, value);
  return data;
}

const publish = (data = form()) => publishFlashAction('en', { status: 'idle' }, data);

beforeEach(() => {
  api.answer = async () => ({});
  api.calls = [];
  api.revalidated = [];
  api.completion = [];
});

describe('publishing a Flash', () => {
  it('sends the photo with what was chosen and the two ticks, then refreshes the page', async () => {
    const result = await publish(form({ viewMode: 'ONCE', audience: 'MATCHES' }));
    expect(result).toEqual({ status: 'success', message: 'Swipe.flash.form.published' });
    expect(api.calls).toHaveLength(1);
    const [, file, fields] = api.calls[0]!;
    expect(file).toBeInstanceOf(File);
    expect(fields).toEqual({ viewMode: 'ONCE', audience: 'MATCHES' });
    expect(api.revalidated).toEqual(['/en/swipe/create']);
  });

  it('passes the 3:4 crop on to the API as the browser sent it, and drops a missing or huge one', async () => {
    const crop = '{"x":0.1,"y":0,"w":0.5625,"h":1}';
    await publish(form({ crop }));
    expect(api.calls[0]![3]).toBe(crop);
    await publish(form());
    expect(api.calls[1]![3]).toBeUndefined();
    await publish(form({ crop: 'x'.repeat(201) }));
    expect(api.calls[2]![3]).toBeUndefined();
  });

  it('answers a crop under what the API takes with its own text', async () => {
    fail(400, 'The crop is too small', 'CROP_TOO_SMALL');
    const result = await publish(form({ crop: '{"x":0,"y":0,"w":0.1,"h":0.1}' }));
    expect(result).toMatchObject({ status: 'error', message: 'Swipe.flash.errors.cropTooSmall' });
    expect(result.values).not.toHaveProperty('crop');
  });

  it.each([
    ['no photo', { file: null }, 'file', 'noFile'],
    ['an empty photo', { file: new File([], 'a.jpg') }, 'file', 'noFile'],
    ['no mode', { viewMode: null }, 'viewMode', 'chooseOne'],
    ['a mode that is not one', { viewMode: 'FOREVER' }, 'viewMode', 'chooseOne'],
    ['no audience', { audience: null }, 'audience', 'chooseOne'],
    ['an audience that is not one', { audience: 'EVERYONE' }, 'audience', 'chooseOne'],
  ])('asks nothing of the API with %s', async (_name, fields, field, text) => {
    const result = await publish(form(fields));
    expect(result.status).toBe('error');
    expect(result.fieldErrors).toEqual({ [field]: `Swipe.flash.errors.${text}` });
    expect(api.calls).toEqual([]);
  });

  it('needs no tick: a form with none publishes, and one with the old ticks is not read for them', async () => {
    for (const fields of [{}, { consent: 'on', ackScreenshots: 'on' }] as Record<
      string,
      string
    >[]) {
      api.calls = [];
      expect((await publish(form(fields))).status).toBe('success');
      expect(api.calls).toHaveLength(1);
    }
  });

  it('refuses a photo over the limit before sending it', async () => {
    const big = new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'big.jpg');
    const result = await publish(form({ file: big }));
    expect(result.fieldErrors).toEqual({ file: 'Swipe.flash.errors.tooBig' });
    expect(api.calls).toEqual([]);
  });

  it('gives back what was chosen after a refusal, and never the photo', async () => {
    const result = await publish(form({ viewMode: 'ONCE', audience: 'MATCHES', file: null }));
    expect(result.values).toEqual({
      viewMode: 'ONCE',
      audience: 'MATCHES',
    });
  });

  it.each([
    [400, 'This image was removed from Swipe and cannot be uploaded', undefined, 'removedImage'],
    [400, 'Only PNG, JPEG and WebP photos are accepted', undefined, 'notImage'],
    [413, undefined, undefined, 'tooBig'],
    [403, 'Your account is suspended', undefined, 'suspended'],
    [403, 'Publishing is not available', undefined, 'cannotPublish'],
    [409, 'You already have the most Flashes you can have live', undefined, 'liveFull'],
    [429, 'Too many Flashes today: try again tomorrow', undefined, 'dayFull'],
    [429, 'Flash is busy right now: try again later', undefined, 'busy'],
    [429, 'Too Many Requests', undefined, 'slowDown'],
    [507, 'Uploads are paused for a while: try again later', undefined, 'diskFull'],
    [503, 'API unreachable', undefined, 'error'],
    [500, undefined, undefined, 'error'],
  ])('answers %i (%s) with its own text, %s', async (status, detail, code, text) => {
    fail(status, detail, code);
    const result = await publish();
    expect(result).toMatchObject({
      status: 'error',
      message: `Swipe.flash.errors.${text}`,
    });
    expect(api.revalidated).toEqual([]);
  });

  it('answers a failure that is not the API’s with the generic text', async () => {
    api.answer = async () => {
      throw new TypeError('boom');
    };
    expect(await publish()).toMatchObject({ message: 'Swipe.flash.errors.error' });
  });

  it('takes an account with no username or age to complete it, in Swipe', async () => {
    fail(409, 'Complete your account first: your username', 'ACCOUNT_INCOMPLETE');
    await expect(publish()).rejects.toBeInstanceOf(Redirected);
    expect(api.completion).toEqual(['en swipe']);
  });
});

describe('ending a Flash', () => {
  const end = (id = FLASH) => deleteFlashAction('es', id, { status: 'idle' }, new FormData());

  it('calls the API with the id and refreshes the page', async () => {
    expect(await end()).toEqual({ status: 'success', message: 'Swipe.flash.mine.deleted' });
    expect(api.calls).toEqual([['delete', FLASH]]);
    expect(api.revalidated).toEqual(['/es/swipe/create']);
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
    expect(api.revalidated).toEqual(['/en/swipe/create']);
  });

  it('normalises a tampered locale before revalidating or redirecting', async () => {
    const evil = '//evil.test?' as 'en';
    await deleteFlashAction(evil, FLASH, { status: 'idle' }, new FormData());
    await blockViewerAction(evil, FLASH, VIEWER, { status: 'idle' }, new FormData());
    expect(api.revalidated).toEqual(['/en/swipe/create', '/en/swipe/create']);

    fail(409, 'Complete your account first', 'ACCOUNT_INCOMPLETE');
    await expect(publishFlashAction(evil, { status: 'idle' }, form())).rejects.toBeInstanceOf(
      Redirected,
    );
    expect(api.completion).toEqual(['en swipe']);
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
