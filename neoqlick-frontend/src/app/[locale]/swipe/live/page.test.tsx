import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';

const notFoundMock = vi.fn(() => {
  throw new Error('NEXT_NOT_FOUND');
});
const requireUserMock = vi.fn();
const getSwipeStatusMock = vi.fn();
const listLiveStreamsMock = vi.fn();
const swipeGateMock = vi.fn();

vi.mock('next/navigation', () => ({ notFound: () => notFoundMock() }));
vi.mock('@/lib/auth/session', () => ({
  requireUser: (...args: unknown[]) => requireUserMock(...args),
}));
vi.mock('@/lib/api/swipe', () => ({
  getSwipeStatus: () => getSwipeStatusMock(),
}));
vi.mock('@/lib/api/swipe-social', () => ({
  listLiveStreams: () => listLiveStreamsMock(),
}));
vi.mock('../Gate', () => ({ SwipeGate: (...args: unknown[]) => swipeGateMock(...args) }));
vi.mock('./actions', () => ({
  refreshLivesAction: vi.fn(),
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
  social: { flash: true, now: true, live: true },
};

describe('SwipeLivePage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireUserMock.mockResolvedValue(undefined);
    swipeGateMock.mockResolvedValue(null);
    getSwipeStatusMock.mockResolvedValue(baseStatus);
    listLiveStreamsMock.mockResolvedValue([]);
  });

  it('calls notFound when Live is off for the member', async () => {
    getSwipeStatusMock.mockResolvedValue({
      ...baseStatus,
      social: { flash: true, now: true, live: false },
    });
    await expect(SwipeLivePage({ params: Promise.resolve({ locale: 'es' }) })).rejects.toThrow(
      'NEXT_NOT_FOUND',
    );
    expect(notFoundMock).toHaveBeenCalledTimes(1);
    expect(listLiveStreamsMock).not.toHaveBeenCalled();
  });

  it('calls notFound when the Live API answers 404', async () => {
    listLiveStreamsMock.mockRejectedValue(new ApiError(404, { detail: 'Not found' }));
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
    listLiveStreamsMock.mockResolvedValue(items);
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
});
