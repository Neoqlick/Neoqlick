import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';

const api = vi.hoisted(() => ({
  put: vi.fn(),
  del: vi.fn(),
  list: vi.fn(),
  report: vi.fn(),
}));
vi.mock('@/lib/api/swipe-social', () => ({
  putFlashAnswer: api.put,
  deleteFlashAnswer: api.del,
  listFlashAnswers: api.list,
  reportFlashAnswer: api.report,
}));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next-intl/server', () => ({ getTranslations: async () => (key: string) => key }));
vi.mock('@/lib/account-complete', () => ({ redirectToCompletion: () => {} }));

import {
  answerStickerAction,
  listAnswersAction,
  reportAnswerAction,
  withdrawAnswerAction,
} from './actions';

const FLASH = '0b1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5b';
const STICKER = '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
const PERSON = 'abcdef0123456789abcdef01';
const refused = (status: number, code?: string) =>
  new ApiError(status, { title: 'x', detail: 'x', ...(code ? { code } : {}) });

beforeEach(() => {
  for (const spy of Object.values(api)) spy.mockReset();
});

describe('answering a sticker', () => {
  it('sends a choice or a trimmed text to the API and returns what it says, results only if sent', async () => {
    api.put.mockResolvedValue({ myAnswer: { choice: 1 }, results: { percent: [40, 60] } });
    expect(await answerStickerAction(FLASH, STICKER, { choice: 1 })).toEqual({
      ok: true,
      myAnswer: { choice: 1 },
      results: { percent: [40, 60] },
    });
    expect(api.put).toHaveBeenCalledWith(FLASH, STICKER, { choice: 1 });
    api.put.mockResolvedValue({ myAnswer: { text: 'hi' } });
    expect(await answerStickerAction(FLASH, STICKER, { text: '  hi  ' })).toEqual({
      ok: true,
      myAnswer: { text: 'hi' },
      results: null,
    });
    expect(api.put).toHaveBeenLastCalledWith(FLASH, STICKER, { text: 'hi' });
  });

  it('asks the API nothing for an id, a value or a text that cannot be valid', async () => {
    for (const call of [
      () => answerStickerAction('nope', STICKER, { choice: 0 }),
      () => answerStickerAction(FLASH, '../x', { choice: 0 }),
      () => answerStickerAction(FLASH, STICKER, { choice: 101 }),
      () => answerStickerAction(FLASH, STICKER, { choice: -1 }),
      () => answerStickerAction(FLASH, STICKER, { choice: 0.5 }),
      () => answerStickerAction(FLASH, STICKER, { text: '   ' }),
      () => answerStickerAction(FLASH, STICKER, { text: 'x'.repeat(201) }),
    ]) {
      expect((await call()).ok).toBe(false);
    }
    expect(api.put).not.toHaveBeenCalled();
  });

  it.each([
    [409, 'ANSWERED', 'answered'],
    [404, undefined, 'gone'],
    [429, undefined, 'tooMany'],
    [400, 'CONTACT_SHARING', 'contact'],
    [500, undefined, 'failed'],
  ])('reads a %s %s refusal as %s', async (status, code, why) => {
    api.put.mockRejectedValue(refused(status, code));
    expect(await answerStickerAction(FLASH, STICKER, { choice: 0 })).toEqual({ ok: false, why });
  });

  it('reads a network failure as failed', async () => {
    api.put.mockRejectedValue(new Error('offline'));
    expect(await answerStickerAction(FLASH, STICKER, { choice: 0 })).toEqual({
      ok: false,
      why: 'failed',
    });
  });
});

describe('withdrawing, listing and reporting', () => {
  it('withdraws with true or false, never throwing', async () => {
    api.del.mockResolvedValue(undefined);
    expect(await withdrawAnswerAction(FLASH, STICKER)).toBe(true);
    api.del.mockRejectedValue(refused(500));
    expect(await withdrawAnswerAction(FLASH, STICKER)).toBe(false);
    expect(await withdrawAnswerAction('x', STICKER)).toBe(false);
  });

  it('lists a page, keeping the page inside what the sheet reads', async () => {
    api.list.mockResolvedValue([{ id: STICKER }]);
    expect(await listAnswersAction(FLASH, 2)).toEqual({ ok: true, stickers: [{ id: STICKER }] });
    expect(api.list).toHaveBeenCalledWith(FLASH, 2);
    await listAnswersAction(FLASH, -4);
    expect(api.list).toHaveBeenLastCalledWith(FLASH, 1);
    await listAnswersAction(FLASH, 9999);
    expect(api.list.mock.lastCall![1]).toBeLessThan(100);
    api.list.mockRejectedValue(refused(403));
    expect(await listAnswersAction(FLASH, 1)).toEqual({ ok: false });
    expect(await listAnswersAction('bad', 1)).toEqual({ ok: false });
  });

  it('reports with a known reason, and says when it was too often', async () => {
    api.report.mockResolvedValue(undefined);
    expect(
      await reportAnswerAction(FLASH, PERSON, { reason: 'SPAM', details: ' x ', block: true }),
    ).toEqual({
      ok: true,
    });
    expect(api.report).toHaveBeenCalledWith(FLASH, PERSON, {
      reason: 'SPAM',
      details: 'x',
      block: true,
    });
    await reportAnswerAction(FLASH, PERSON, { reason: 'SPAM' });
    expect(api.report).toHaveBeenLastCalledWith(FLASH, PERSON, {
      reason: 'SPAM',
      details: undefined,
      block: false,
    });
    expect(await reportAnswerAction(FLASH, PERSON, { reason: 'NONSENSE' })).toEqual({
      ok: false,
      why: 'failed',
    });
    api.report.mockRejectedValue(refused(429));
    expect(await reportAnswerAction(FLASH, PERSON, { reason: 'SPAM' })).toEqual({
      ok: false,
      why: 'tooMany',
    });
  });
});
