import { beforeEach, describe, expect, it, vi } from 'vitest';

type Call = { path: string; query: Record<string, unknown> };
const sent = vi.hoisted(() => ({
  calls: [] as { path: string; query: Record<string, unknown> }[],
  handler: null as null | ((call: { path: string; query: Record<string, unknown> }) => unknown),
}));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => ({ value: 'token' }) }),
  headers: async () => new Headers(),
}));
vi.mock('./client', () => ({
  apiFetch: async (path: string, options: { query?: Record<string, unknown> } = {}) => {
    const call = { path, query: options.query ?? {} };
    sent.calls.push(call);
    return sent.handler?.(call);
  },
}));

import {
  listCruisingAttendeesPage,
  listCruisingMeetupsPage,
  listCruisingTripsPage,
  listCruisingVisitorsPage,
} from './cruising-community';
import { isCruisingFavorite, listCruisingFavoritesPage } from './cruising';
import { ApiError } from './errors';
import { cleanCursor } from './paging';

beforeEach(() => {
  sent.calls.length = 0;
  sent.handler = null;
});

describe('every paged list sends its cursor as after and hands the next one on', () => {
  it.each([
    ['meetups', () => listCruisingMeetupsPage({ countryCode: 'ES' }, 'c1'), '/cruising/meetups'],
    ['trips', () => listCruisingTripsPage('c1'), '/cruising/trips'],
    [
      'visitors',
      () => listCruisingVisitorsPage('ES', 'madrid', 'c1'),
      '/cruising/places/ES/madrid/visitors',
    ],
    ['attendees', () => listCruisingAttendeesPage('m1', 'c1'), '/cruising/meetups/m1/attendees'],
    ['favourites', () => listCruisingFavoritesPage('c1'), '/cruising/favorites'],
  ])('%s', async (_name, run, path) => {
    sent.handler = () => ({ items: [{ id: 'x' }], nextCursor: 'c2' });
    const page = await run();
    expect(sent.calls).toEqual([{ path, query: expect.objectContaining({ after: 'c1' }) }]);
    expect(page.nextCursor).toBe('c2');
    expect(page.items).toHaveLength(1);
  });

  it('keeps the filter of the meetups beside the cursor', async () => {
    sent.handler = () => ({ items: [], nextCursor: null });
    await listCruisingMeetupsPage({ countryCode: 'ES', citySlug: 'madrid' }, 'c1');
    expect(sent.calls[0]!.query).toEqual({ countryCode: 'ES', citySlug: 'madrid', after: 'c1' });
  });

  it('reads an answer with no cursor (an older API) as the last page', async () => {
    sent.handler = () => ({ items: [] });
    expect((await listCruisingTripsPage()).nextCursor).toBeNull();
  });
});

describe('a cursor the API refuses does not break the page', () => {
  it.each([
    ['meetups', () => listCruisingMeetupsPage({}, 'old')],
    ['trips', () => listCruisingTripsPage('old')],
    ['visitors', () => listCruisingVisitorsPage('ES', 'madrid', 'old')],
    ['attendees', () => listCruisingAttendeesPage('m1', 'old')],
    ['favourites', () => listCruisingFavoritesPage('old')],
  ])('%s: a 400 shows the first page', async (_name, run) => {
    sent.handler = (call: Call) => {
      if (call.query.after) throw new ApiError(400, {});
      return { items: [{ id: 'first' }], nextCursor: null };
    };
    expect((await run()).items).toEqual([{ id: 'first' }]);
    expect(sent.calls).toHaveLength(2);
    expect(sent.calls[1]!.query.after).toBeUndefined();
  });

  it('but another failure still fails', async () => {
    sent.handler = () => {
      throw new ApiError(500, {});
    };
    await expect(listCruisingTripsPage('c1')).rejects.toBeInstanceOf(ApiError);
  });
});

describe('cleanCursor', () => {
  it('lets through what the API writes and drops what is not a token', () => {
    expect(
      cleanCursor('2027-01-01T10:00:00.000Z_11111111-1111-4111-8111-111111111111'),
    ).toBeTruthy();
    expect(cleanCursor('abc_DEF-123=')).toBe('abc_DEF-123=');
    for (const bad of [undefined, '', 'a b', '<x>', 'x'.repeat(201), ['a'], 5]) {
      expect(cleanCursor(bad), String(bad)).toBeUndefined();
    }
  });
});

describe('favourites with no highest number', () => {
  it('asks the API whether one spot is saved, whatever the count, in one request', async () => {
    sent.handler = () => ({ saved: true });
    expect(await isCruisingFavorite('spot-240')).toBe(true);
    expect(sent.calls).toEqual([{ path: '/cruising/favorites/spot-240', query: {} }]);
  });
});
