import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';

const notFoundMock = vi.fn(() => {
  throw new Error('NEXT_NOT_FOUND');
});
const requireUserMock = vi.fn();
const getSwipeStatusMock = vi.fn();
const listMySwipePhotosMock = vi.fn();
const listNowCitiesMock = vi.fn();
const getNowListMock = vi.fn();
const swipeGateMock = vi.fn();

vi.mock('next/navigation', () => ({ notFound: () => notFoundMock() }));
vi.mock('@/lib/auth/session', () => ({
  requireUser: (...args: unknown[]) => requireUserMock(...args),
}));
vi.mock('@/lib/api/swipe', () => ({
  getSwipeStatus: () => getSwipeStatusMock(),
  listMySwipePhotos: () => listMySwipePhotosMock(),
}));
vi.mock('@/lib/api/swipe-social', () => ({
  listNowCities: () => listNowCitiesMock(),
  getNowList: () => getNowListMock(),
}));
vi.mock('../Gate', () => ({ SwipeGate: (...args: unknown[]) => swipeGateMock(...args) }));
vi.mock('./actions', () => ({
  startNowAction: vi.fn(),
  stopNowAction: vi.fn(),
  refreshNowAction: vi.fn(),
  nowInterestAction: vi.fn(),
  reportNowAction: vi.fn(),
}));
vi.mock('@/components/swipe/NowView', () => ({
  NowView: (props: Record<string, unknown>) => ({ type: 'NowView', props }),
}));

import SwipeNowPage from './page';

const baseStatus = {
  onboarded: true,
  allowed: true,
  suspended: false,
  profile: { blurPhotos: false },
  social: { flash: true, now: true },
};

describe('SwipeNowPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireUserMock.mockResolvedValue(undefined);
    swipeGateMock.mockResolvedValue(null);
    getSwipeStatusMock.mockResolvedValue(baseStatus);
    listNowCitiesMock.mockResolvedValue([{ id: 'ES-madrid', name: 'Madrid', countryCode: 'ES' }]);
    getNowListMock.mockResolvedValue({ mine: null, waiting: false, items: [] });
    listMySwipePhotosMock.mockResolvedValue([{ id: 'p1', status: 'LIVE', inAlbum: false }]);
  });

  it('calls notFound when Now is off for the member', async () => {
    getSwipeStatusMock.mockResolvedValue({ ...baseStatus, social: { flash: true, now: false } });
    await expect(SwipeNowPage({ params: Promise.resolve({ locale: 'es' }) })).rejects.toThrow(
      'NEXT_NOT_FOUND',
    );
    expect(notFoundMock).toHaveBeenCalledTimes(1);
    expect(getNowListMock).not.toHaveBeenCalled();
  });

  it('calls notFound when the Now API answers 404', async () => {
    getNowListMock.mockRejectedValue(new ApiError(404, { detail: 'Not found' }));
    await expect(SwipeNowPage({ params: Promise.resolve({ locale: 'en' }) })).rejects.toThrow(
      'NEXT_NOT_FOUND',
    );
    expect(notFoundMock).toHaveBeenCalledTimes(1);
  });

  it('renders the no-live-photo state cleanly instead of crashing when GET /swipe/now returns 403', async () => {
    getNowListMock.mockRejectedValue(
      new ApiError(403, { detail: 'You need a live photo on your profile to use Now' }),
    );
    listMySwipePhotosMock.mockResolvedValue([]);

    const element = (await SwipeNowPage({
      params: Promise.resolve({ locale: 'es' }),
    })) as unknown as { props: { hasLivePhoto: boolean; initial: unknown } };

    expect(element.props.hasLivePhoto).toBe(false);
    expect(element.props.initial).toEqual({ mine: null, waiting: false, items: [] });
  });
});
