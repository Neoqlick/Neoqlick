import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';

const notFoundMock = vi.fn(() => {
  throw new Error('NEXT_NOT_FOUND');
});
const requireUserMock = vi.fn();
const getSwipeStatusMock = vi.fn();
const getLiveListingMock = vi.fn();
const listCardsMock = vi.fn();
const swipeGateMock = vi.fn();
const listRecordingsMock = vi.fn();

vi.mock('next/navigation', () => ({ notFound: () => notFoundMock() }));
vi.mock('@/lib/auth/session', () => ({
  requireUser: (...args: unknown[]) => requireUserMock(...args),
}));
vi.mock('@/lib/api/swipe', () => ({
  getSwipeStatus: () => getSwipeStatusMock(),
}));
vi.mock('@/lib/api/swipe-social', () => ({
  getLiveListing: () => getLiveListingMock(),
  listLiveScheduleCards: (after?: string | null) => listCardsMock(after),
}));
vi.mock('@/lib/api/swipe-recordings', () => ({
  listLiveRecordings: () => listRecordingsMock(),
}));
vi.mock('../Gate', () => ({ SwipeGate: (...args: unknown[]) => swipeGateMock(...args) }));
vi.mock('./actions', () => ({
  refreshLivesAction: vi.fn(),
  reminderAction: vi.fn(),
  scheduleCardsAction: vi.fn(),
}));
vi.mock('@/components/swipe/LiveDirectory', () => ({
  LiveDirectory: (props: Record<string, unknown>) => ({ type: 'LiveDirectory', props }),
}));

import SwipeLivePage from './page';

const baseStatus = {
  onboarded: true,
  allowed: true,
  suspended: false,
  profile: { blurPhotos: false },
};

describe('SwipeLivePage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireUserMock.mockResolvedValue(undefined);
    swipeGateMock.mockResolvedValue(null);
    getSwipeStatusMock.mockResolvedValue(baseStatus);
    getLiveListingMock.mockResolvedValue({ items: [], can: { practice: true } });
    listCardsMock.mockResolvedValue({ items: [], next: null });
    listRecordingsMock.mockResolvedValue({ items: [], next: null });
  });

  it('calls notFound when the Live API answers 404', async () => {
    getLiveListingMock.mockRejectedValue(new ApiError(404, { detail: 'Not found' }));
    await expect(SwipeLivePage({ params: Promise.resolve({ locale: 'en' }) })).rejects.toThrow(
      'NEXT_NOT_FOUND',
    );
    expect(notFoundMock).toHaveBeenCalledTimes(1);
  });

  it('passes initial streams and blur flag to LiveDirectory', async () => {
    const items = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        title: 'Cafe en Madrid',
        audience: 'DECK' as const,
        viewerCount: 3,
        startedAt: '2026-12-02T17:00:00.000Z',
        fromMatch: false,
        mine: false,
        host: { nickname: 'Alex', verified: true, photoId: null },
      },
    ];
    getLiveListingMock.mockResolvedValue({ items, can: { practice: true } });
    getSwipeStatusMock.mockResolvedValue({
      ...baseStatus,
      profile: { blurPhotos: true },
    });

    const element = (await SwipeLivePage({
      params: Promise.resolve({ locale: 'es' }),
    })) as unknown as { props: { initial: unknown; blur: boolean; locale: string } };

    expect(element.props.locale).toBe('es');
    expect(element.props.blur).toBe(true);
    expect(element.props.initial).toEqual(items);
  });

  const card = {
    id: '22222222-2222-4222-8222-222222222222',
    title: '',
    startsAt: '2026-12-30T20:00:00.000Z',
    host: { nickname: 'Sam', verified: false, photoId: null },
    reminded: false,
  };
  const run = async () =>
    (await SwipeLivePage({
      params: Promise.resolve({ locale: 'en' }),
    })) as unknown as {
      props: { schedule?: { initial: { items: unknown[]; next: string | null } } };
    };

  it('offers the recordings only to a person who has some', async () => {
    const hasRecordings = async () =>
      (
        (await SwipeLivePage({ params: Promise.resolve({ locale: 'en' }) })) as unknown as {
          props: { hasRecordings: boolean };
        }
      ).props.hasRecordings;
    expect(await hasRecordings()).toBe(false);
    listRecordingsMock.mockResolvedValue({ items: [{ id: 'r1' }], next: null });
    expect(await hasRecordings()).toBe(true);
  });

  it('keeps the page whole when the recordings cannot be read: no link, no error', async () => {
    listRecordingsMock.mockRejectedValue(new Error('down'));
    const element = (await SwipeLivePage({
      params: Promise.resolve({ locale: 'en' }),
    })) as unknown as { props: { hasRecordings: boolean } };
    expect(element.props.hasRecordings).toBe(false);
  });

  it('asks for no schedule route and draws no cards from an API that does not say it takes them', async () => {
    listCardsMock.mockResolvedValue({ items: [card], next: null });
    const element = await run();
    expect(listCardsMock).not.toHaveBeenCalled();
    expect(element.props.schedule).toBeUndefined();
  });

  it('gives the first cards when the API takes schedules', async () => {
    getLiveListingMock.mockResolvedValue({ items: [], can: { schedule: true } });
    listCardsMock.mockResolvedValue({ items: [card], next: 'c1' });
    const element = await run();
    expect(element.props.schedule?.initial).toEqual({ items: [card], next: 'c1' });
  });

  it('reads on past a page that comes empty with a next one, but not for ever', async () => {
    getLiveListingMock.mockResolvedValue({ items: [], can: { schedule: true } });
    listCardsMock
      .mockResolvedValueOnce({ items: [], next: 'a' })
      .mockResolvedValueOnce({ items: [card], next: null });
    expect((await run()).props.schedule?.initial.items).toEqual([card]);
    expect(listCardsMock).toHaveBeenNthCalledWith(2, 'a');

    listCardsMock.mockReset();
    listCardsMock.mockResolvedValue({ items: [], next: 'more' });
    const element = await run();
    expect(listCardsMock).toHaveBeenCalledTimes(5);
    expect(element.props.schedule?.initial).toEqual({ items: [], next: 'more' });
  });

  it('still shows the Lives on air when the cards fail', async () => {
    getLiveListingMock.mockResolvedValue({ items: [], can: { schedule: true } });
    listCardsMock.mockRejectedValue(new ApiError(500, {}));
    const element = await run();
    expect(element.props.schedule).toBeUndefined();
  });
});
