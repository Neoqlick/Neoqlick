import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  getNowList: vi.fn(),
  sendNowInterest: vi.fn(),
  startNow: vi.fn(),
  stopNow: vi.fn(),
  reportSwipe: vi.fn(),
}));
vi.mock('@/lib/api/swipe-social', () => api);
vi.mock('@/lib/api/swipe', async (original) => ({
  ...(await original<object>()),
  reportSwipe: api.reportSwipe,
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next-intl/server', () => ({
  getTranslations:
    async ({ namespace }: { namespace: string }) =>
    (key: string) =>
      `${namespace}.${key}`,
}));

import { ApiError } from '@/lib/api/errors';
import { nowInterestAction, reportNowAction, startNowAction } from './actions';

const ID = '11111111-1111-4111-8111-111111111111';
const good = { cityId: 'ES-madrid', intention: 'CHAT', line: 'hi', minutes: 60 };

beforeEach(() => {
  vi.clearAllMocks();
});

describe('Now Server Actions never trust the shape of their input', () => {
  it.each([
    null,
    undefined,
    'x',
    [],
    {},
    { ...good, cityId: 5 },
    { ...good, line: null },
    { ...good, minutes: '60' },
  ])('startNowAction(%j) answers invalid and starts nothing', async (bad) => {
    expect(await startNowAction('en', bad)).toMatchObject({ ok: false, error: 'invalid' });
    expect(api.startNow).not.toHaveBeenCalled();
  });

  it('startNowAction still refuses a well-shaped but unknown value with its own message', async () => {
    expect(await startNowAction('en', { ...good, intention: 'NOPE' })).toEqual({
      ok: false,
      message: 'Swipe.now.errors.generic',
    });
    expect(api.startNow).not.toHaveBeenCalled();
  });

  it('startNowAction with a good shape starts', async () => {
    api.startNow.mockResolvedValue({ id: ID });
    api.getNowList.mockResolvedValue({ items: [] });
    expect(await startNowAction('en', good)).toMatchObject({ ok: true });
  });

  it.each([
    [undefined, true],
    [5, true],
    [ID, 'yes'],
    [ID, undefined],
  ])('nowInterestAction(%j, %j) answers invalid and sends nothing', async (id, interested) => {
    expect(await nowInterestAction('en', id, interested)).toMatchObject({
      ok: false,
      error: 'invalid',
    });
    expect(api.sendNowInterest).not.toHaveBeenCalled();
  });

  it.each([null, 3, { availabilityId: 1, reason: 'SPAM' }, { availabilityId: ID }])(
    'reportNowAction(%j) answers invalid and sends nothing',
    async (bad) => {
      expect(await reportNowAction('en', bad)).toEqual({ ok: false, error: 'invalid' });
      expect(api.reportSwipe).not.toHaveBeenCalled();
    },
  );

  it('reportNowAction passes a good report on', async () => {
    api.reportSwipe.mockResolvedValueOnce(undefined);
    expect(await reportNowAction('en', { availabilityId: ID, reason: 'SPAM' })).toEqual({
      ok: true,
    });
  });
});

describe('Now has no daily or per-session limit: a plain 429 is only the throttle', () => {
  it('starting again and again is never refused for how many starts there were', async () => {
    api.startNow.mockResolvedValue({ id: ID });
    api.getNowList.mockResolvedValue({ items: [] });
    for (let i = 0; i < 5; i += 1) {
      expect(await startNowAction('en', good), `start ${i + 1}`).toMatchObject({ ok: true });
    }
  });

  it('says to wait a minute when a start is throttled, and never a daily limit', async () => {
    api.startNow.mockRejectedValue(new ApiError(429));
    expect(await startNowAction('en', good)).toEqual({
      ok: false,
      message: 'Swipe.now.errors.waitAMinute',
    });
  });

  it('says to wait a minute when saying yes is throttled, with nothing about a maximum of choices', async () => {
    api.sendNowInterest.mockRejectedValue(new ApiError(429));
    expect(await nowInterestAction('en', ID, true)).toEqual({
      ok: false,
      message: 'Swipe.now.errors.waitAMinute',
    });
  });
});
