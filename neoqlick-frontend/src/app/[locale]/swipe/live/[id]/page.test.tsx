import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';

const notFoundMock = vi.fn(() => {
  throw new Error('NEXT_NOT_FOUND');
});
const redirectMock = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
const getLiveStreamMock = vi.fn();
const getLiveSummaryMock = vi.fn();
const listRecordingsMock = vi.fn();

vi.mock('next/navigation', () => ({
  notFound: () => notFoundMock(),
  redirect: (to: string) => redirectMock(to),
}));
vi.mock('@/lib/auth/session', () => ({ requireUser: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/api/swipe', () => ({
  getSwipeStatus: () => Promise.resolve({ onboarded: true, profile: { blurPhotos: false } }),
}));
vi.mock('@/lib/api/swipe-social', () => ({
  getLiveStream: (id: string) => getLiveStreamMock(id),
  getLiveSummary: (id: string) => getLiveSummaryMock(id),
}));
vi.mock('@/lib/api/swipe-recordings', () => ({
  listLiveRecordings: () => listRecordingsMock(),
}));
vi.mock('../../Gate', () => ({ SwipeGate: () => Promise.resolve(null) }));
vi.mock('../actions', () => ({ liveTicketAction: vi.fn(), reportLiveAction: vi.fn() }));
vi.mock('@/components/swipe/LiveViewer', () => ({ LiveViewer: () => null }));
vi.mock('@/components/swipe/LiveEndedPage', () => ({ LiveEndedPage: () => null }));

import SwipeLiveRoomPage from './page';
import { LiveEndedPage } from '@/components/swipe/LiveEndedPage';
import { LiveViewer } from '@/components/swipe/LiveViewer';

const ID = '11111111-1111-4111-8111-111111111111';
const SUMMARY = {
  duration: 60,
  watchers: 1,
  peakViewers: 1,
  hearts: 0,
  comments: 0,
  newMatches: 0,
};
const open = () => SwipeLiveRoomPage({ params: Promise.resolve({ locale: 'es', id: ID }) });

describe('the page of a Live by its id', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getLiveStreamMock.mockResolvedValue({ id: ID, mine: false });
    listRecordingsMock.mockResolvedValue({ items: [], next: null });
  });

  it('shows the summary to the host of a Live that has ended', async () => {
    getLiveStreamMock.mockRejectedValue(new ApiError(404, { detail: 'gone' }));
    getLiveSummaryMock.mockResolvedValue(SUMMARY);
    const element = (await open()) as { type: unknown; props: Record<string, unknown> };
    expect(getLiveSummaryMock).toHaveBeenCalledWith(ID);
    expect(element.type).toBe(LiveEndedPage);
    expect(element.props).toMatchObject({ locale: 'es', summary: SUMMARY });
  });

  it('tells the ended page that the Live was recorded, so that it does not say that nothing was saved', async () => {
    getLiveStreamMock.mockRejectedValue(new ApiError(404, { detail: 'gone' }));
    getLiveSummaryMock.mockResolvedValue(SUMMARY);
    listRecordingsMock.mockResolvedValue({
      items: [
        { id: 'r1', liveId: 'someone-else' },
        { id: 'r2', liveId: ID },
      ],
      next: null,
    });
    const element = (await open()) as { props: Record<string, unknown> };
    expect(element.props).toMatchObject({ recorded: true });
  });

  it.each([
    [
      'no recording of this Live',
      () => listRecordingsMock.mockResolvedValue({ items: [], next: null }),
    ],
    [
      'a list that could not be read',
      () => listRecordingsMock.mockRejectedValue(new Error('down')),
    ],
  ])('says it was not recorded with %s, and still shows the summary', async (_name, setUp) => {
    getLiveStreamMock.mockRejectedValue(new ApiError(404, { detail: 'gone' }));
    getLiveSummaryMock.mockResolvedValue(SUMMARY);
    setUp();
    const element = (await open()) as { props: Record<string, unknown> };
    expect(element.props).toMatchObject({ summary: SUMMARY, recorded: false });
  });

  it.each([
    [
      'a 404 (somebody else, or none)',
      () => getLiveSummaryMock.mockRejectedValue(new ApiError(404, {})),
    ],
    ['a failure', () => getLiveSummaryMock.mockRejectedValue(new Error('down'))],
    [
      'an answer that is not a summary',
      () => getLiveSummaryMock.mockResolvedValue({ duration: 'x' }),
    ],
  ])('is as it was for anybody else: %s is a 404', async (_name, setUp) => {
    getLiveStreamMock.mockRejectedValue(new ApiError(404, { detail: 'gone' }));
    setUp();
    await expect(open()).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('asks for no summary while the Live is on: the host goes to the studio, the others watch', async () => {
    getLiveStreamMock.mockResolvedValue({ id: ID, mine: true });
    await expect(open()).rejects.toThrow('NEXT_REDIRECT /es/swipe/live/go');
    getLiveStreamMock.mockResolvedValue({ id: ID, mine: false });
    expect(((await open()) as { type: unknown }).type).toBe(LiveViewer);
    expect(getLiveSummaryMock).not.toHaveBeenCalled();
  });

  it('lets any other error through', async () => {
    getLiveStreamMock.mockRejectedValue(new ApiError(500, { detail: 'boom' }));
    await expect(open()).rejects.toThrow();
    expect(getLiveSummaryMock).not.toHaveBeenCalled();
  });
});
