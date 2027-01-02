import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { SWIPE_TERMS_VERSION } from '@/lib/swipe-terms';
import {
  blockPersonAction,
  messagesAction,
  onboardAction,
  replacePhotoAction,
  uploadAlbumPhotoAction,
  uploadPhotoAction,
  voteAction,
} from './actions';

// A plain function, not `vi.fn`: Vitest would report the rejections it records as unhandled.
const api = vi.hoisted(() => ({
  answer: (async () => ({})) as () => Promise<unknown>,
  voteSwipe: async () => api.answer(),
  uploadSwipePhoto: async (_file: File, album?: boolean, crop?: string, replaces?: string) => {
    api.crops.push(crop);
    api.albums.push(album);
    api.replaced.push(replaces);
    return api.answer();
  },
  crops: [] as (string | undefined)[],
  albums: [] as (boolean | undefined)[],
  replaced: [] as (string | undefined)[],
  blockSwipePerson: async (body: unknown) => {
    api.blocked.push(body);
    return api.answer();
  },
  blocked: [] as unknown[],
  readSwipeMessages: async (...args: unknown[]) => {
    api.reads.push(args);
    return api.answer();
  },
  reads: [] as unknown[][],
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
  blockSwipePerson: api.blockSwipePerson,
  onboardSwipe: api.onboardSwipe,
  readSwipeMessages: api.readSwipeMessages,
}));
vi.mock('@/lib/auth/session', () => ({ getCurrentUser: async () => ({ id: 'u1' }) }));
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('next/cache', () => cache);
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
    [404, { ok: false, gone: true, throttled: false }],
    [429, { ok: false, gone: false, throttled: true }],
    [502, { ok: false, gone: false, throttled: false }],
  ])(
    'answers an API status %i as %j (404 gone, a 429 is only the throttle)',
    async (status, expected) => {
      fail(status);
      expect(await voteAction(PHOTO, true, true)).toEqual(expected);
    },
  );
});

describe('the tick at an upload', () => {
  const file = () => new File(['x'], 'a.webp', { type: 'image/webp' });

  it('is not needed for a profile photo or an album photo (the terms carry the declaration)', async () => {
    api.answer = async () => ({});
    const data = new FormData();
    data.set('file', file());
    expect(await uploadPhotoAction('en', data)).toEqual({ ok: true });
    expect(await uploadAlbumPhotoAction('en', data)).toEqual({ ok: true });
  });
});

describe('replacing a photo that still has the old mark', () => {
  const send = () => {
    const data = new FormData();
    data.set('file', new File(['x'], 'a.webp', { type: 'image/webp' }));
    data.set('crop', '{"x":0,"y":0,"w":1,"h":1}');
    api.replaced.length = 0;
    return replacePhotoAction('en', PHOTO, data);
  };

  it('sends the id of the photo it replaces with the new one', async () => {
    api.answer = async () => ({});
    expect(await send()).toEqual({ ok: true });
    expect(api.replaced).toEqual([PHOTO]);
  });

  it('does not ask the API for an id that is not one', async () => {
    api.replaced.length = 0;
    const data = new FormData();
    data.set('file', new File(['x'], 'a.webp', { type: 'image/webp' }));
    expect(await replacePhotoAction('en', 'not-an-id', data)).toEqual({
      ok: false,
      message: 'Swipe.upload.replaceGone',
    });
    expect(api.replaced).toEqual([]);
  });

  it('says the photo is gone on a 404 and refreshes the page it was on', async () => {
    cache.revalidatePath.mockClear();
    fail(404);
    expect(await send()).toEqual({ ok: false, message: 'Swipe.upload.replaceGone' });
    expect(cache.revalidatePath).toHaveBeenCalled();
  });

  it('says the photo changed on a PHOTO_CHANGED 409, not that the gallery is full', async () => {
    api.answer = async () => {
      throw new ApiError(409, { code: 'PHOTO_CHANGED' });
    };
    cache.revalidatePath.mockClear();
    expect(await send()).toEqual({ ok: false, message: 'Swipe.upload.replaceChanged' });
    expect(cache.revalidatePath).toHaveBeenCalled();
  });

  it('keeps the usual answers for the rest: a refused image (400) and the throttle (429)', async () => {
    fail(400);
    expect(await send()).toEqual({ ok: false, message: 'Swipe.upload.notImage' });
    fail(429);
    expect(await send()).toEqual({ ok: false, message: 'Swipe.upload.waitAMinute' });
  });

  it('says the server is busy for a moment on PHOTO_BUSY (503), for a replacement', async () => {
    api.answer = async () => {
      throw new ApiError(503, { code: 'PHOTO_BUSY' });
    };
    expect(await send()).toEqual({ ok: false, message: 'Swipe.upload.busy' });
    fail(503);
    expect(await send()).toEqual({ ok: false, message: 'Swipe.upload.error' });
  });

  it('a plain upload never sends one', async () => {
    api.answer = async () => ({});
    const data = new FormData();
    data.set('file', new File(['x'], 'a.webp', { type: 'image/webp' }));
    api.replaced.length = 0;
    await uploadPhotoAction('en', data);
    expect(api.replaced).toEqual([undefined]);
  });
});

describe('uploading with a crop', () => {
  const send = (crop?: string) => {
    const data = new FormData();
    data.set('file', new File(['x'], 'a.webp', { type: 'image/webp' }));
    if (crop !== undefined) data.set('crop', crop);
    api.crops.length = 0;
    api.answer = async () => ({});
    return uploadPhotoAction('en', data);
  };

  it('passes the crop to the API unchanged', async () => {
    const crop = '{"x":0.1,"y":0,"w":0.5625,"h":1}';
    expect(await send(crop)).toEqual({ ok: true });
    expect(api.crops).toEqual([crop]);
  });

  it('sends the album flag together with the crop for the private album', async () => {
    const data = new FormData();
    data.set('file', new File(['x'], 'a.webp', { type: 'image/webp' }));
    data.set('crop', '{"x":0,"y":0,"w":1,"h":1}');
    api.crops.length = 0;
    api.albums.length = 0;
    api.answer = async () => ({});
    expect(await uploadAlbumPhotoAction('en', data)).toEqual({ ok: true });
    expect(api.albums).toEqual([true]);
    expect(api.crops).toEqual(['{"x":0,"y":0,"w":1,"h":1}']);
  });

  it('answers a 400 CROP_TOO_SMALL with its own text, and any other 400 with notImage', async () => {
    const data = () => {
      const form = new FormData();
      form.set('file', new File(['x'], 'a.webp', { type: 'image/webp' }));
      return form;
    };
    api.answer = async () => {
      throw new ApiError(400, { detail: 'Too small', code: 'CROP_TOO_SMALL' });
    };
    expect(await uploadPhotoAction('en', data())).toEqual({
      ok: false,
      message: 'Swipe.upload.cropTooSmall',
    });
    api.answer = async () => {
      throw new ApiError(400, { detail: 'Not an image' });
    };
    expect(await uploadPhotoAction('en', data())).toEqual({
      ok: false,
      message: 'Swipe.upload.notImage',
    });
  });

  it('sends none when there is none, or when it is not a short text', async () => {
    for (const crop of [undefined, '', 'x'.repeat(201)]) {
      await send(crop);
      expect(api.crops).toEqual([undefined]);
    }
  });
});

describe('uploading when the API answers 403', () => {
  const upload = () => {
    const data = new FormData();
    data.set('file', new File(['x'], 'a.webp', { type: 'image/webp' }));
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
    return uploadPhotoAction('en', data);
  };

  it('does not say "maximum of photos" when the rules are what changed', async () => {
    api.answer = async () => {
      throw new ApiError(409, { detail: 'Confirm your age and accept the rules first' });
    };
    expect(await upload()).toEqual({ ok: false, message: 'Swipe.upload.rulesChanged' });
  });

  it('says the server is busy for a moment on PHOTO_BUSY (503) for a new upload too', async () => {
    api.answer = async () => {
      throw new ApiError(503, { code: 'PHOTO_BUSY' });
    };
    expect(await upload()).toEqual({ ok: false, message: 'Swipe.upload.busy' });
  });

  it('has no text for a full gallery: there is no such answer, a 409 that is not the rules is a plain error', async () => {
    api.answer = async () => {
      throw new ApiError(409, { detail: 'Something else' });
    };
    expect(await upload()).toEqual({ ok: false, message: 'Swipe.upload.error' });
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

describe('blocking the person of a photo or a match', () => {
  const MATCH = '6a1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5b';

  it('sends the photo or the match, one of them, and never an account id', async () => {
    api.blocked.length = 0;
    api.answer = async () => undefined;
    expect(await blockPersonAction({ photoId: PHOTO })).toEqual({ ok: true });
    expect(await blockPersonAction({ matchId: MATCH })).toEqual({ ok: true });
    expect(api.blocked).toEqual([{ photoId: PHOTO }, { matchId: MATCH }]);
  });

  it('sends nothing for both, for neither or for a text that is not an id', async () => {
    api.blocked.length = 0;
    for (const input of [
      { photoId: PHOTO, matchId: MATCH },
      {},
      { photoId: 'not-an-id' },
      { matchId: '../../x' },
      { photoId: '' },
    ]) {
      expect(await blockPersonAction(input), JSON.stringify(input)).toEqual({ ok: false });
    }
    expect(api.blocked).toEqual([]);
  });

  it('says it did not work for any answer of the API but success (404 included)', async () => {
    for (const status of [404, 403, 429, 500]) {
      fail(status);
      expect(await blockPersonAction({ photoId: PHOTO }), String(status)).toEqual({ ok: false });
    }
  });
});

describe('the messages of a chat', () => {
  const MATCH = '11111111-1111-4111-8111-111111111111';

  it('gives the items with the cards of the shared Lives, after a message or not', async () => {
    api.reads = [];
    api.answer = async () => ({
      items: [{ id: 'm' }],
      cards: [{ messageId: 'm', state: 'ended' }],
    });
    expect(await messagesAction(MATCH, 'since')).toEqual({
      ok: true,
      items: [{ id: 'm' }],
      cards: [{ messageId: 'm', state: 'ended' }],
    });
    expect(api.reads).toEqual([[MATCH, 'since']]);
  });

  it('says the match is gone for a 404 and only that, and reads nothing for a bad id', async () => {
    fail(404);
    expect(await messagesAction(MATCH)).toEqual({ ok: false, gone: true });
    fail(503);
    expect(await messagesAction(MATCH)).toEqual({ ok: false, gone: false });
    api.reads = [];
    expect(await messagesAction('nope')).toEqual({ ok: false, gone: true });
    expect(api.reads).toEqual([]);
  });
});
