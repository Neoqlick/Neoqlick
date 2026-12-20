import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { sendVerification, withdrawVerification } from './verification-send';

const api = vi.hoisted(() => ({
  uploaded: [] as Array<[string, File]>,
  withdrawn: 0,
  answer: (async () => ({})) as () => Promise<unknown>,
  revalidated: [] as unknown[][],
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/api/adult', () => ({
  uploadAdultVerification: async (app: string, file: File) => {
    api.uploaded.push([app, file]);
    return api.answer();
  },
  withdrawMyAdultVerification: async () => {
    api.withdrawn += 1;
    return api.answer();
  },
}));
vi.mock('next/cache', () => ({
  revalidatePath: (...args: unknown[]) => {
    api.revalidated.push(args);
  },
}));
vi.mock('next-intl/server', () => ({
  getTranslations:
    async ({ namespace }: { namespace: string }) =>
    (key: string) =>
      `${namespace}.${key}`,
}));

function form(file: File | null, consent: string | null = 'on'): FormData {
  const data = new FormData();
  if (file) data.set('file', file);
  if (consent !== null) data.set('consent', consent);
  return data;
}
const photo = (bytes = 4) => new File([new Uint8Array(bytes)], 'me.webp', { type: 'image/webp' });

beforeEach(() => {
  api.uploaded.length = 0;
  api.withdrawn = 0;
  api.revalidated.length = 0;
  api.answer = async () => ({});
});

describe('sendVerification', () => {
  it('sends the photo from the app and refreshes the home of the app', async () => {
    expect(await sendVerification('es', 'SWIPE', form(photo()), '/es/swipe/me')).toEqual({
      ok: true,
    });
    expect(api.uploaded).toHaveLength(1);
    expect(api.uploaded[0]![0]).toBe('SWIPE');
    expect(api.revalidated).toEqual([['/es/swipe/me', 'layout']]);
  });

  it.each([
    ['no file', form(null), 'noFile'],
    ['an empty file', form(photo(0)), 'noFile'],
    ['a file over 5 MB', form(photo(5 * 1024 * 1024 + 1)), 'tooBig'],
    ['no tick', form(photo(), null), 'consentMissing'],
    ['a tick that is not on', form(photo(), 'true'), 'consentMissing'],
  ])('refuses %s before asking the API', async (_name, data, key) => {
    expect(await sendVerification('es', 'CRUISING', data, '/es/cruising')).toEqual({
      ok: false,
      message: `Verification.errors.${key}`,
    });
    expect(api.uploaded).toHaveLength(0);
    expect(api.revalidated).toHaveLength(0);
  });

  it.each([
    [400, { code: 'PHOTO_REFUSED' }, 'photoRefused'],
    [400, { code: 'CONSENT_REQUIRED' }, 'consentMissing'],
    [409, { detail: 'You are verified already' }, 'alreadyVerified'],
    [413, {}, 'tooLarge'],
    [429, {}, 'tooManyToday'],
  ])('says the refusal %s of the API', async (status, problem, key) => {
    api.answer = async () => {
      throw new ApiError(status, problem);
    };
    expect(await sendVerification('en', 'VIDEOCHAT', form(photo()), '/en/videochat/me')).toEqual({
      ok: false,
      message: `Verification.errors.${key}`,
    });
    expect(api.revalidated).toHaveLength(0);
  });

  it('says a plain error when the API cannot be reached', async () => {
    api.answer = async () => {
      throw new Error('down');
    };
    expect(await sendVerification('en', 'SWIPE', form(photo()), '/en/swipe/me')).toEqual({
      ok: false,
      message: 'Verification.errors.error',
    });
  });
});

describe('withdrawVerification', () => {
  it('withdraws and refreshes', async () => {
    expect(await withdrawVerification('es', '/es/cruising')).toEqual({ ok: true });
    expect(api.withdrawn).toBe(1);
    expect(api.revalidated).toEqual([['/es/cruising', 'layout']]);
  });

  it('says an error and does not refresh when it fails', async () => {
    api.answer = async () => {
      throw new ApiError(500, {});
    };
    expect(await withdrawVerification('es', '/es/cruising')).toEqual({
      ok: false,
      message: 'Verification.errors.error',
    });
    expect(api.revalidated).toHaveLength(0);
  });
});
