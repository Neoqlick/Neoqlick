import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ nearbyPlaces: vi.fn(), searchPlaces: vi.fn() }));
vi.mock('@/lib/api/swipe-places', () => api);
const redirectToCompletion = vi.hoisted(() => vi.fn());
vi.mock('@/lib/account-complete', () => ({ redirectToCompletion }));

import { ApiError } from '@/lib/api/errors';
import { nearbyPlacesAction, searchPlacesAction } from './place-actions';

const MADRID = { lat: 40.417, lon: -3.704 };
const spies = ['log', 'info', 'warn', 'error', 'debug'].map((name) =>
  vi.spyOn(console, name as 'log').mockImplementation(() => {}),
);

beforeEach(() => {
  api.nearbyPlaces.mockReset().mockResolvedValue([{ token: 't', name: 'Cafe' }]);
  api.searchPlaces.mockReset().mockResolvedValue([]);
  redirectToCompletion.mockReset();
  for (const spy of spies) spy.mockClear();
});
afterEach(() => {
  // Nothing of a lookup is ever logged, whatever came of it.
  for (const spy of spies) expect(spy).not.toHaveBeenCalled();
});

describe('the nearby lookup', () => {
  it('asks the API with a position the browser rounded', async () => {
    expect(await nearbyPlacesAction('en', MADRID)).toEqual({
      ok: true,
      items: [{ token: 't', name: 'Cafe' }],
    });
    expect(api.nearbyPlaces).toHaveBeenCalledWith(MADRID);
  });

  it('refuses a position that was not rounded, and anything that is not one, without asking the API', async () => {
    for (const raw of [
      { lat: 40.41683, lon: -3.70379 },
      { lat: 40.4168, lon: -3.704 },
      { lat: 91, lon: 0 },
      { lat: '40.417', lon: -3.704 },
      { lat: Number.NaN, lon: 0 },
      { lat: 40.417 },
      null,
      undefined,
      'x',
      [],
    ]) {
      expect(await nearbyPlacesAction('en', raw)).toEqual({ ok: false, why: 'unavailable' });
    }
    expect(api.nearbyPlaces).not.toHaveBeenCalled();
  });

  it('says "gate" for a refusal of the account and "unavailable" for anything else', async () => {
    for (const [status, why] of [
      [409, 'gate'],
      [403, 'gate'],
      [401, 'gate'],
      [429, 'unavailable'],
      [502, 'unavailable'],
      [503, 'unavailable'],
    ] as const) {
      api.nearbyPlaces.mockRejectedValueOnce(new ApiError(status, {}));
      expect(await nearbyPlacesAction('en', MADRID)).toEqual({ ok: false, why });
    }
    api.nearbyPlaces.mockRejectedValueOnce(new Error('network'));
    expect(await nearbyPlacesAction('en', MADRID)).toEqual({ ok: false, why: 'unavailable' });
  });

  it('sends a person whose account is incomplete to finish it', async () => {
    api.nearbyPlaces.mockRejectedValueOnce(new ApiError(409, { code: 'ACCOUNT_INCOMPLETE' }));
    await nearbyPlacesAction('es', MADRID);
    expect(redirectToCompletion).toHaveBeenCalledWith('es', 'swipe');
  });
});

describe('the search lookup', () => {
  it('sends the trimmed text and, when there is one, the rounded position', async () => {
    await searchPlacesAction('en', ' Cafe ', MADRID);
    expect(api.searchPlaces).toHaveBeenCalledWith('Cafe', MADRID);
    await searchPlacesAction('en', 'Cafe', null);
    expect(api.searchPlaces).toHaveBeenLastCalledWith('Cafe', null);
    await searchPlacesAction('en', 'Cafe', undefined);
    expect(api.searchPlaces).toHaveBeenLastCalledWith('Cafe', null);
  });

  it('refuses a text under three characters, a non-text and a position that is not rounded', async () => {
    for (const [text, raw] of [
      ['ab', null],
      [7, null],
      [null, null],
      ['Cafe', { lat: 40.41683, lon: -3.70379 }],
      ['Cafe', 'x'],
      ['Cafe', { lat: 1 }],
    ] as const) {
      expect(await searchPlacesAction('en', text, raw)).toEqual({ ok: false, why: 'unavailable' });
    }
    expect(api.searchPlaces).not.toHaveBeenCalled();
  });

  it('cuts the text at 100 characters before it leaves', async () => {
    await searchPlacesAction('en', 'a'.repeat(400), null);
    expect(api.searchPlaces.mock.calls[0]![0]).toHaveLength(100);
  });

  it('says "gate" for a refused account', async () => {
    api.searchPlaces.mockRejectedValueOnce(new ApiError(403, { code: 'ACCOUNT_SUSPENDED' }));
    expect(await searchPlacesAction('en', 'Cafe', null)).toEqual({ ok: false, why: 'gate' });
  });
});
