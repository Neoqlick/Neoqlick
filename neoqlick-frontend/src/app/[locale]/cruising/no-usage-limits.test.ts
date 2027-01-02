import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  createCruisingCheckIn: vi.fn(),
  openCruisingConversation: vi.fn(),
  saveCruisingReview: vi.fn(),
  setCruisingFavorite: vi.fn(),
  updateCruisingMedia: vi.fn(),
  updateCruisingSpot: vi.fn(),
  reportCruising: vi.fn(),
}));
const community = vi.hoisted(() => ({
  createCruisingMeetup: vi.fn(),
  createCruisingSafetyAlert: vi.fn(),
  createCruisingTrip: vi.fn(),
}));
const notifications = vi.hoisted(() => ({
  winkCruisingMember: vi.fn(),
  setCruisingVisits: vi.fn(),
}));
vi.mock('@/lib/api/cruising', async (original) => ({ ...(await original<object>()), ...api }));
vi.mock('@/lib/api/cruising-community', async (original) => ({
  ...(await original<object>()),
  ...community,
}));
vi.mock('@/lib/api/cruising-notifications', async (original) => ({
  ...(await original<object>()),
  ...notifications,
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock('@/lib/webapp-request', () => ({ appPath: async (path: string) => path }));
vi.mock('next-intl/server', () => ({
  getTranslations:
    async ({ namespace }: { namespace: string }) =>
    (key: string) =>
      `${namespace}.${key}`,
}));

import { ApiError } from '@/lib/api/errors';
import {
  checkInAction,
  favoriteAction,
  reviewAction,
  startConversationAction,
  updateMediaAction,
  updateSpotAction,
} from './actions';
import { createTripAction, planMeetupAction } from './community-actions';
import { winkAction } from './notifications-actions';

const ID = '11111111-1111-4111-8111-111111111111';
const idle = { status: 'idle' } as const;
const refuse = (status: number) => new ApiError(status, {});
const form = (entries: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
};
const soon = () => new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString();
const day = (ahead: number) => new Date(Date.now() + ahead * 86_400_000).toISOString().slice(0, 10);

beforeEach(() => vi.clearAllMocks());

/** Each way Cruising once said "you used up the day or the week": a 429 is now only a brake. */
describe('a 429 of Cruising is a wait of a minute, never a day or a week', () => {
  const cases: [string, () => Promise<unknown>, (status: number) => void, string][] = [
    [
      'a review',
      () => reviewAction('en', ID, idle, form({ rating: '4', text: 'good' })),
      (s) => api.saveCruisingReview.mockRejectedValue(refuse(s)),
      'Cruising.reviews',
    ],
    [
      'a check-in',
      () => checkInAction('en', ID, idle, form({ hours: '2' })),
      (s) => api.createCruisingCheckIn.mockRejectedValue(refuse(s)),
      'Cruising.presence',
    ],
    [
      'a new conversation',
      () => startConversationAction('en', 'maria', idle, new FormData()),
      (s) => api.openCruisingConversation.mockRejectedValue(refuse(s)),
      'Cruising.members',
    ],
    [
      'a change to a spot',
      () => updateSpotAction('en', ID, idle, form({ name: 'A good place' })),
      (s) => api.updateCruisingSpot.mockRejectedValue(refuse(s)),
      'Cruising.spotForm',
    ],
    [
      'a wink',
      () => winkAction('en', 'maria', idle, new FormData()),
      (s) => notifications.winkCruisingMember.mockRejectedValue(refuse(s)),
      'Cruising.winks',
    ],
    [
      'a meetup',
      () =>
        planMeetupAction(
          'en',
          ID,
          idle,
          form({ title: 'Evening', hours: '2', startsAt: soon().replace(/\.\d+Z$/, 'Z') }),
        ),
      (s) => community.createCruisingMeetup.mockRejectedValue(refuse(s)),
      'Cruising.meetups',
    ],
  ];

  it.each(cases)('%s', async (_name, run, rejectWith, namespace) => {
    rejectWith(429);
    expect(await run()).toMatchObject({ status: 'error', message: `${namespace}.waitAMinute` });
  });

  // A 409 on a new conversation is "no username yet" (a redirect), not a cap.
  const conflicts = cases.filter(([name]) => name !== 'a new conversation');
  it.each(conflicts)(
    '%s: a 409 of an older API never reads as a cap',
    async (_n, run, rejectWith, ns) => {
      rejectWith(409);
      const answer = (await run()) as { message?: string };
      expect(answer.message).not.toMatch(/tooMany|limit|full/i);
      expect(answer.message?.startsWith(ns)).toBe(true);
    },
  );
});

describe('what stays a daily count still says so', () => {
  it('reports, and safety alerts are not part of this', async () => {
    const { reportAction } = await import('./actions');
    api.reportCruising.mockRejectedValue(refuse(429));
    expect(
      await reportAction(
        'en',
        { kind: 'spot', id: ID },
        idle,
        form({ reason: 'SPAM', details: 'this is spam for sure' }),
      ),
    ).toMatchObject({ message: 'Cruising.report.tooManyToday' });
  });
});

describe('with many of everything', () => {
  it('saves a favourite and a trip whatever the count; a 409 of an older API is a plain error', async () => {
    api.setCruisingFavorite.mockResolvedValue(undefined);
    expect(await favoriteAction('en', ID, true, idle, new FormData())).toMatchObject({
      status: 'success',
    });
    api.setCruisingFavorite.mockRejectedValue(refuse(409));
    expect(await favoriteAction('en', ID, true, idle, new FormData())).toEqual({
      status: 'error',
      message: 'Cruising.favorites.error',
    });
    community.createCruisingTrip.mockRejectedValue(refuse(409));
    expect(
      await createTripAction(
        'en',
        { countryCode: 'ES', citySlug: 'madrid' },
        idle,
        form({ from: day(5), to: day(7) }),
      ),
    ).toEqual({
      status: 'error',
      message: 'Cruising.trips.error',
      values: { from: day(5), to: day(7) },
    });
  });

  it('a meetup of any number of places goes to the API', async () => {
    community.createCruisingMeetup.mockResolvedValue({ id: ID });
    const answer = await planMeetupAction(
      'en',
      ID,
      idle,
      form({
        title: 'Big evening',
        hours: '2',
        capacity: '500',
        startsAt: soon().replace(/\.\d+Z$/, 'Z'),
      }),
    );
    expect(answer).toMatchObject({ status: 'success' });
    expect(community.createCruisingMeetup).toHaveBeenCalledWith(
      expect.objectContaining({ capacity: 500 }),
    );
  });

  it('moves an item to any place of a long list, and a full-album 409 is a plain error', async () => {
    api.updateCruisingMedia.mockResolvedValue(undefined);
    expect(await updateMediaAction('en', 'abcdefgh12', { position: 250 })).toEqual({ ok: true });
    api.updateCruisingMedia.mockRejectedValue(refuse(409));
    expect(await updateMediaAction('en', 'abcdefgh12', { album: 'PRIVATE' })).toEqual({
      ok: false,
      message: 'Cruising.media.errors.error',
    });
  });
});
