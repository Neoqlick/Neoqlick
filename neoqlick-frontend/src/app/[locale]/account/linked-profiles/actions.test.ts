import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { LINKS_TEXT_VERSION } from '@/lib/linked-profiles';

const api = vi.hoisted(() => ({ setAdultLink: vi.fn() }));
vi.mock('@/lib/api/adult', () => api);
vi.mock('@/lib/account-links', () => ({
  accountUrl: (locale: string, path = '') => `https://account.example/${locale}${path}`,
}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));

import { linkedProfileAction } from './actions';

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

const back = (result: string, locale = 'es') =>
  `REDIRECT https://account.example/${locale}/linked-profiles?result=${result}`;

beforeEach(() => {
  api.setAdultLink.mockReset().mockResolvedValue(undefined);
});

describe('turning a linked-profiles switch on or off', () => {
  it('turns it on with the version of the text the form carried, and shows the page again', async () => {
    await expect(
      linkedProfileAction(
        'es',
        form({ app: 'swipe', enabled: 'on', textVersion: LINKS_TEXT_VERSION }),
      ),
    ).rejects.toThrow(back('saved'));
    expect(api.setAdultLink).toHaveBeenCalledWith('swipe', {
      app: 'swipe',
      enabled: true,
      textVersion: LINKS_TEXT_VERSION,
    });
  });

  it('forwards the version the page showed, never the current one: a stale page is refused by the API', async () => {
    await expect(
      linkedProfileAction('es', form({ app: 'swipe', enabled: 'on', textVersion: '2026-01-01.1' })),
    ).rejects.toThrow(back('saved'));
    expect(api.setAdultLink).toHaveBeenCalledWith(
      'swipe',
      expect.objectContaining({ textVersion: '2026-01-01.1' }),
    );
  });

  it('turns it off when the box is not in the form, with no version needed', async () => {
    await expect(
      linkedProfileAction('en', form({ app: 'cruising', textVersion: '' })),
    ).rejects.toThrow(back('saved', 'en'));
    expect(api.setAdultLink).toHaveBeenCalledWith(
      'cruising',
      expect.objectContaining({ enabled: false }),
    );
  });

  it('sends nothing for an app that is not Cruising or Swipe, or a turn-on with no version', async () => {
    for (const fields of [
      { app: 'videochat', enabled: 'on', textVersion: LINKS_TEXT_VERSION },
      { app: '', enabled: 'on', textVersion: LINKS_TEXT_VERSION },
      { app: 'swipe', enabled: 'on', textVersion: '' },
    ]) {
      await expect(linkedProfileAction('en', form(fields)), JSON.stringify(fields)).rejects.toThrow(
        back('error', 'en'),
      );
    }
    expect(api.setAdultLink).not.toHaveBeenCalled();
  });

  it.each([
    ['LINKS_TEXT_CHANGED', 'textChanged'],
    ['NOT_ENTERED', 'notEntered'],
    ['LINKS_UNAVAILABLE', 'unavailable'],
  ])('says what a 409 %s means, with its own word', async (code, word) => {
    api.setAdultLink.mockRejectedValue(new ApiError(409, { code }));
    await expect(
      linkedProfileAction('en', form({ app: 'swipe', enabled: 'on', textVersion: '2026-01-01.1' })),
    ).rejects.toThrow(back(word, 'en'));
  });

  it('sends a signed-out person to sign in, and says nothing specific about other errors', async () => {
    const fields = { app: 'swipe', enabled: 'on', textVersion: LINKS_TEXT_VERSION };
    api.setAdultLink.mockRejectedValue(new ApiError(401));
    await expect(linkedProfileAction('fr', form(fields))).rejects.toThrow('REDIRECT /fr/login');
    api.setAdultLink.mockRejectedValue(new ApiError(500));
    await expect(linkedProfileAction('fr', form(fields))).rejects.toThrow(back('error', 'fr'));
    // A bare 409 is not one of the three.
    api.setAdultLink.mockRejectedValue(new ApiError(409));
    await expect(linkedProfileAction('fr', form(fields))).rejects.toThrow(back('error', 'fr'));
  });

  it('never puts the app in the address it goes back to', async () => {
    for (const app of ['cruising', 'swipe']) {
      const error = await linkedProfileAction(
        'es',
        form({ app, enabled: 'on', textVersion: LINKS_TEXT_VERSION }),
      ).catch((caught: Error) => caught.message);
      expect(error).not.toMatch(/cruising|swipe/i);
    }
  });
});
