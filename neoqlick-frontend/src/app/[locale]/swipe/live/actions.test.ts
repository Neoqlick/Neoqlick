import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';

const api = vi.hoisted(() => ({
  startLiveStream: vi.fn(),
  issueLiveTicket: vi.fn(),
  endLiveStream: vi.fn(),
  listLiveStreams: vi.fn(),
  goLiveStream: vi.fn(),
  getLiveStream: vi.fn(),
  reportSwipe: vi.fn(),
  listSwipeMatches: vi.fn(),
  shareLiveInChat: vi.fn(),
  createLiveSchedule: vi.fn(),
  listMyLiveSchedules: vi.fn(),
  updateLiveSchedule: vi.fn(),
  deleteLiveSchedule: vi.fn(),
  listLiveScheduleCards: vi.fn(),
  setLiveReminder: vi.fn(),
  getLiveSummary: vi.fn(),
}));
vi.mock('@/lib/api/swipe-social', () => api);
vi.mock('@/lib/api/swipe', async (original) => ({
  ...(await original<object>()),
  reportSwipe: api.reportSwipe,
  listSwipeMatches: api.listSwipeMatches,
  shareLiveInChat: api.shareLiveInChat,
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next-intl/server', () => ({
  getTranslations:
    async ({ namespace }: { namespace: string }) =>
    (key: string) =>
      `${namespace}.${key}`,
}));

import {
  createScheduleAction,
  deleteScheduleAction,
  endLiveAction,
  goLiveAction,
  liveCardAction,
  liveSummaryAction,
  liveTicketAction,
  mySchedulesAction,
  reminderAction,
  reportLiveAction,
  scheduleCardsAction,
  shareLiveAction,
  shareTargetsAction,
  startLiveAction,
  updateScheduleAction,
} from './actions';

const ID = '11111111-1111-4111-8111-111111111111';
const good = { title: 'Hola' };

beforeEach(() => {
  vi.clearAllMocks();
});

describe('Live Server Actions never trust the shape of their input', () => {
  it.each([null, undefined, 'x', 42, [], { ...good, title: 5 }, { fallbackTitle: 5 }])(
    'startLiveAction(%j) answers invalid and calls nothing',
    async (bad) => {
      const result = await startLiveAction('en', bad);
      expect(result).toMatchObject({ ok: false, error: 'invalid' });
      expect(api.startLiveStream).not.toHaveBeenCalled();
    },
  );

  it('startLiveAction with a good shape still starts', async () => {
    api.startLiveStream.mockResolvedValue({ id: ID });
    api.issueLiveTicket.mockResolvedValue({ ticket: 't' });
    expect(await startLiveAction('en', good)).toMatchObject({ ok: true });
    expect(api.startLiveStream).toHaveBeenCalledWith({
      title: 'Hola',
      audience: 'DECK',
      consent: true,
      ackScreenshots: true,
      record: false,
    });
  });

  it('startLiveAction asks to wait a minute when the API answers 429 (there is no daily limit)', async () => {
    api.startLiveStream.mockRejectedValue(new ApiError(429));
    expect(await startLiveAction('en', good)).toEqual({
      ok: false,
      message: 'Swipe.live.errors.tooMany',
    });
  });

  it('startLiveAction tells a full server from one that is off', async () => {
    api.startLiveStream.mockRejectedValueOnce(
      new ApiError(503, { title: 'Busy', code: 'LIVE_CAPACITY' }),
    );
    expect(await startLiveAction('en', good)).toEqual({
      ok: false,
      message: 'Swipe.live.errors.busy',
    });
    api.startLiveStream.mockRejectedValueOnce(
      new ApiError(503, { title: 'Off', code: 'LIVE_UNAVAILABLE' }),
    );
    expect(await startLiveAction('en', good)).toEqual({
      ok: false,
      message: 'Swipe.live.errors.unavailable',
    });
  });

  it.each([
    null,
    undefined,
    7,
    { liveId: 5, reason: 'SPAM' },
    { liveId: ID },
    { liveId: ID, reason: 'SPAM', block: 'x' },
  ])('reportLiveAction(%j) answers invalid and sends nothing', async (bad) => {
    expect(await reportLiveAction('en', bad)).toEqual({ ok: false, error: 'invalid' });
    expect(api.reportSwipe).not.toHaveBeenCalled();
  });

  it('reportLiveAction refuses an unknown reason or a bad id as invalid', async () => {
    expect(await reportLiveAction('en', { liveId: ID, reason: 'NOPE' })).toEqual({
      ok: false,
      error: 'invalid',
    });
    expect(await reportLiveAction('en', { liveId: 'nope', reason: 'SPAM' })).toEqual({
      ok: false,
      error: 'invalid',
    });
  });

  it('reportLiveAction passes a good report on and says "gone" when the API answers 404', async () => {
    api.reportSwipe.mockResolvedValueOnce(undefined);
    expect(await reportLiveAction('en', { liveId: ID, reason: 'SPAM', details: ' x ' })).toEqual({
      ok: true,
    });
    expect(api.reportSwipe).toHaveBeenCalledWith(
      expect.objectContaining({ liveId: ID, reason: 'SPAM', details: 'x' }),
    );
    api.reportSwipe.mockRejectedValueOnce(new ApiError(404));
    expect(await reportLiveAction('en', { liveId: ID, reason: 'SPAM' })).toEqual({
      ok: false,
      gone: true,
    });
    api.reportSwipe.mockRejectedValueOnce(new ApiError(500));
    expect(await reportLiveAction('en', { liveId: ID, reason: 'SPAM' })).toEqual({
      ok: false,
      gone: false,
    });
  });

  it('liveTicketAction and endLiveAction never throw on a non-string id', async () => {
    expect(await liveTicketAction(undefined)).toEqual({ ok: false, reason: 'gone' });
    expect(await liveTicketAction({ id: ID })).toEqual({ ok: false, reason: 'gone' });
    expect(await endLiveAction('en', 12)).toEqual({ ok: false, error: 'invalid' });
    expect(api.issueLiveTicket).not.toHaveBeenCalled();
    expect(api.endLiveStream).not.toHaveBeenCalled();
  });
});

describe('starting a Live with no title', () => {
  const rule = { audience: 'DECK', consent: true, ackScreenshots: true, record: false };
  const missingTitle = () =>
    new ApiError(400, { title: 'Bad request', errors: [{ path: 'title', message: 'required' }] });

  beforeEach(() => {
    api.startLiveStream.mockResolvedValue({ id: ID });
    api.issueLiveTicket.mockResolvedValue({ ticket: 't' });
  });

  it('sends no title at all when none was typed, or only spaces', async () => {
    expect(await startLiveAction('en', {})).toMatchObject({ ok: true });
    expect(await startLiveAction('en', { title: '  \n ' })).toMatchObject({ ok: true });
    expect(api.startLiveStream).toHaveBeenCalledTimes(2);
    for (const call of api.startLiveStream.mock.calls) expect(call[0]).toEqual(rule);
  });

  it('turns line breaks of a typed title into spaces and sends it trimmed', async () => {
    await startLiveAction('en', { title: ' Late\nnight ' });
    expect(api.startLiveStream).toHaveBeenCalledWith({ title: 'Late night', ...rule });
  });

  it('refuses a title over 80 characters before asking the API', async () => {
    expect(await startLiveAction('en', { title: 'x'.repeat(81) })).toEqual({
      ok: false,
      message: 'Swipe.live.errors.titleTooLong',
    });
    expect(api.startLiveStream).not.toHaveBeenCalled();
  });

  it('against an API that still wants a title, starts again once with the nickname', async () => {
    api.startLiveStream.mockRejectedValueOnce(missingTitle());
    const result = await startLiveAction('en', { fallbackTitle: 'Host_1' });
    expect(result).toMatchObject({ ok: true });
    expect(api.startLiveStream).toHaveBeenCalledTimes(2);
    expect(api.startLiveStream).toHaveBeenNthCalledWith(1, rule);
    expect(api.startLiveStream).toHaveBeenNthCalledWith(2, { title: 'Host_1', ...rule });
    expect(api.issueLiveTicket).toHaveBeenCalledTimes(1);
  });

  it('asks again only once, and only for a missing title', async () => {
    api.startLiveStream.mockRejectedValue(missingTitle());
    expect(await startLiveAction('en', { fallbackTitle: 'Host_1' })).toEqual({
      ok: false,
      message: 'Swipe.live.errors.titleForbidden',
    });
    expect(api.startLiveStream).toHaveBeenCalledTimes(2);

    api.startLiveStream.mockReset().mockRejectedValue(new ApiError(400));
    await startLiveAction('en', { fallbackTitle: 'Host_1' });
    expect(api.startLiveStream).toHaveBeenCalledTimes(1);

    api.startLiveStream.mockReset().mockRejectedValue(new ApiError(503));
    await startLiveAction('en', { fallbackTitle: 'Host_1' });
    expect(api.startLiveStream).toHaveBeenCalledTimes(1);
  });

  it('never replaces a title the person typed: the answer is the contact rule', async () => {
    api.startLiveStream.mockRejectedValue(missingTitle());
    expect(await startLiveAction('en', { title: 'Call 600', fallbackTitle: 'Host_1' })).toEqual({
      ok: false,
      message: 'Swipe.live.errors.titleForbidden',
    });
    expect(api.startLiveStream).toHaveBeenCalledTimes(1);
  });
});

describe('Live ticket and start answers of the API', () => {
  it('maps the 503 codes of a busy or unavailable Live', async () => {
    api.issueLiveTicket.mockRejectedValueOnce(new ApiError(503, { code: 'LIVE_CAPACITY' }));
    expect(await liveTicketAction(ID)).toEqual({ ok: false, reason: 'busy' });
    api.issueLiveTicket.mockRejectedValueOnce(new ApiError(503, { code: 'LIVE_UNAVAILABLE' }));
    expect(await liveTicketAction(ID)).toEqual({ ok: false, reason: 'unavailable' });
    // The API being down is not "busy": the viewer retries.
    api.issueLiveTicket.mockRejectedValueOnce(new ApiError(503));
    expect(await liveTicketAction(ID)).toEqual({ ok: false, reason: 'error' });
  });

  it('keeps 404 as gone and 403 as removed', async () => {
    api.issueLiveTicket.mockRejectedValueOnce(new ApiError(404));
    expect(await liveTicketAction(ID)).toEqual({ ok: false, reason: 'gone' });
    api.issueLiveTicket.mockRejectedValueOnce(new ApiError(403));
    expect(await liveTicketAction(ID)).toEqual({ ok: false, reason: 'kicked' });
  });

  it('start says Live is unavailable on a 503', async () => {
    api.startLiveStream.mockRejectedValueOnce(new ApiError(503, { code: 'LIVE_UNAVAILABLE' }));
    expect(await startLiveAction('en', good)).toEqual({
      ok: false,
      message: 'Swipe.live.errors.unavailable',
    });
  });
});

describe('a page left open while the rules changed', () => {
  const oldRules = () => new ApiError(409, { code: 'TERMS_NOT_ACCEPTED' });
  const message = 'Swipe.onboarding.rulesChanged';
  const startsAt = '2027-01-01T20:00:00.000Z';

  it('says that the rules changed, not that there is a Live already', async () => {
    api.startLiveStream.mockRejectedValueOnce(oldRules());
    expect(await startLiveAction('en', good)).toEqual({ ok: false, message });
    api.goLiveStream.mockRejectedValueOnce(oldRules());
    expect(await goLiveAction('en', ID)).toEqual({ ok: false, message });
    api.createLiveSchedule.mockRejectedValueOnce(oldRules());
    expect(await createScheduleAction('en', { startsAt })).toEqual({ ok: false, message });
  });

  it('still says there is a Live already on any other 409', async () => {
    api.startLiveStream.mockRejectedValueOnce(new ApiError(409, { code: 'OTHER' }));
    expect(await startLiveAction('en', good)).toEqual({
      ok: false,
      message: 'Swipe.live.errors.alreadyLive',
    });
  });
});

describe('sharing a Live in a chat', () => {
  const MATCH = '22222222-2222-4222-8222-222222222222';

  it('gives the share sheet each match as who and a face, and nothing else of the match', async () => {
    api.listSwipeMatches.mockResolvedValue([
      {
        id: MATCH,
        partner: { nickname: 'ana', verified: true, photoId: 'p1', bio: 'private', albumPhotos: 2 },
        lastMessage: { text: 'secret', mine: true, at: 'x' },
        unread: 3,
      },
      { id: ID, partner: { nickname: '', verified: false, photoId: null }, unread: 0 },
    ]);
    expect(await shareTargetsAction()).toEqual({
      ok: true,
      items: [{ id: MATCH, nickname: 'ana', verified: true, photoId: 'p1' }],
    });
  });

  it('says it could not read the matches, never an empty list', async () => {
    api.listSwipeMatches.mockRejectedValue(new ApiError(503));
    expect(await shareTargetsAction()).toEqual({ ok: false });
  });

  it('sends the Live to the match with the ids and nothing else', async () => {
    api.shareLiveInChat.mockResolvedValue({ id: 'm' });
    expect(await shareLiveAction(MATCH, ID)).toEqual({ ok: true });
    expect(api.shareLiveInChat).toHaveBeenCalledWith(MATCH, ID);
  });

  it.each([404, 400, 429, 503])('answers not sent when the API answers %i', async (status) => {
    api.shareLiveInChat.mockRejectedValue(new ApiError(status));
    expect(await shareLiveAction(MATCH, ID)).toEqual({ ok: false });
  });

  it.each([
    [null, ID],
    [MATCH, undefined],
    ['x', ID],
    [MATCH, '../y'],
    [5, 6],
  ])('calls nothing for ids that are not ids (%j, %j)', async (match, live) => {
    expect(await shareLiveAction(match, live)).toEqual({ ok: false });
    expect(api.shareLiveInChat).not.toHaveBeenCalled();
  });
});

describe('the report of a comment of a Live’s room', () => {
  const COMMENT = '33333333-3333-4333-8333-333333333333';

  it('sends the comment’s id with the Live’s, and nothing else of it', async () => {
    api.reportSwipe.mockResolvedValue(undefined);
    expect(
      await reportLiveAction('en', { liveId: ID, commentId: COMMENT, reason: 'HARASSMENT' }),
    ).toEqual({ ok: true });
    expect(api.reportSwipe).toHaveBeenCalledWith({
      liveId: ID,
      commentId: COMMENT,
      reason: 'HARASSMENT',
      block: false,
    });
  });

  it('sends no commentId for a report of the Live', async () => {
    api.reportSwipe.mockResolvedValue(undefined);
    await reportLiveAction('en', { liveId: ID, reason: 'SPAM' });
    expect(api.reportSwipe.mock.calls.at(-1)![0]).not.toHaveProperty('commentId');
  });

  it.each(['x', '../y', ''])('refuses %j as a comment id and sends nothing', async (commentId) => {
    api.reportSwipe.mockClear();
    expect(await reportLiveAction('en', { liveId: ID, commentId, reason: 'SPAM' })).toEqual({
      ok: false,
      error: 'invalid',
    });
    expect(api.reportSwipe).not.toHaveBeenCalled();
  });

  it('answers gone for the 404 of a comment that is not found, as for a Live', async () => {
    api.reportSwipe.mockRejectedValue(new ApiError(404));
    expect(
      await reportLiveAction('en', { liveId: ID, commentId: COMMENT, reason: 'SPAM' }),
    ).toEqual({ ok: false, gone: true });
  });
});

describe('the recording of a Live', () => {
  beforeEach(() => {
    api.startLiveStream.mockResolvedValue({ id: ID });
    api.issueLiveTicket.mockResolvedValue({ ticket: 't' });
    api.goLiveStream.mockResolvedValue({ id: ID });
  });

  it('is asked for only when the page says it showed the sentence that says so', async () => {
    await startLiveAction('en', { ...good, record: true });
    expect(api.startLiveStream).toHaveBeenLastCalledWith(expect.objectContaining({ record: true }));
    for (const input of [good, { ...good, record: false }]) {
      await startLiveAction('en', input);
      expect(api.startLiveStream).toHaveBeenLastCalledWith(
        expect.objectContaining({ record: false }),
      );
    }
  });

  it('is never a truthy thing other than true: a record that is not a boolean is refused', async () => {
    for (const record of ['true', 1, {}]) {
      expect(await startLiveAction('en', { ...good, record })).toMatchObject({ error: 'invalid' });
    }
    expect(api.startLiveStream).not.toHaveBeenCalled();
  });

  it('is not asked for by a practice, which declares nothing', async () => {
    await startLiveAction('en', { practice: true, record: true });
    expect(api.startLiveStream).toHaveBeenCalledExactlyOnceWith({
      audience: 'DECK',
      practice: true,
    });
  });

  it('goes with "Go live" of a practice only as true, never as anything else', async () => {
    await goLiveAction('en', ID, true);
    expect(api.goLiveStream).toHaveBeenLastCalledWith(ID, true);
    for (const record of [undefined, false, 'true', 1]) {
      await goLiveAction('en', ID, record);
      expect(api.goLiveStream).toHaveBeenLastCalledWith(ID, false);
    }
  });
});

describe('a practice', () => {
  it('is asked for with no declaration, never the title fallback, and keeps its title', async () => {
    api.startLiveStream.mockResolvedValue({ id: ID, practice: true });
    api.issueLiveTicket.mockResolvedValue({ ticket: 't' });
    expect(await startLiveAction('en', { title: 'Night', practice: true })).toMatchObject({
      ok: true,
    });
    expect(api.startLiveStream).toHaveBeenCalledExactlyOnceWith({
      title: 'Night',
      audience: 'DECK',
      practice: true,
    });
  });

  it('is not retried with the nickname when the API wants a title: it is a new API’s', async () => {
    api.startLiveStream.mockRejectedValue(
      new ApiError(400, { errors: [{ path: 'title', message: 'Required' }] }),
    );
    const result = await startLiveAction('en', { practice: true, fallbackTitle: 'Host_1' });
    expect(result.ok).toBe(false);
    expect(api.startLiveStream).toHaveBeenCalledTimes(1);
  });

  it('goes live with the declaration the button makes, and answers with the card', async () => {
    api.goLiveStream.mockResolvedValue({ id: ID });
    expect(await goLiveAction('en', ID)).toEqual({ ok: true, stream: { id: ID } });
    expect(api.goLiveStream).toHaveBeenCalledExactlyOnceWith(ID, false);
  });

  it.each([null, undefined, 5, 'nope'])('goLiveAction(%j) calls nothing', async (bad) => {
    expect(await goLiveAction('en', bad)).toMatchObject({ ok: false, gone: true });
    expect(api.goLiveStream).not.toHaveBeenCalled();
  });

  it.each([
    [404, undefined, 'generic', true],
    [403, undefined, 'cannotStart', undefined],
    [409, undefined, 'alreadyLive', undefined],
    [429, undefined, 'tooMany', undefined],
    [503, 'LIVE_CAPACITY', 'busy', undefined],
    [503, 'LIVE_UNAVAILABLE', 'unavailable', undefined],
    [500, undefined, 'generic', undefined],
  ])('answers %s with the start’s words', async (status, code, key, gone) => {
    api.goLiveStream.mockRejectedValue(new ApiError(status, code ? { code } : {}));
    const result = await goLiveAction('en', ID);
    expect(result).toMatchObject({ ok: false, message: `Swipe.live.errors.${key}` });
    expect('gone' in result ? result.gone : undefined).toBe(gone);
  });

  it('reads the card of the room for a page with no answer, and says when it is gone', async () => {
    api.getLiveStream.mockResolvedValueOnce({ id: ID, practice: true });
    expect(await liveCardAction(ID)).toEqual({ ok: true, stream: { id: ID, practice: true } });
    api.getLiveStream.mockRejectedValueOnce(new ApiError(404));
    expect(await liveCardAction(ID)).toEqual({ ok: false, gone: true });
    api.getLiveStream.mockRejectedValueOnce(new ApiError(500));
    expect(await liveCardAction(ID)).toEqual({ ok: false, gone: false });
    expect(await liveCardAction('x')).toEqual({ ok: false, gone: true });
  });
});

describe('liveSummaryAction', () => {
  const summary = {
    duration: 60,
    watchers: 2,
    peakViewers: 2,
    hearts: 5,
    comments: 1,
    newMatches: 0,
  };

  it('answers the summary of the Live, and nothing else when there is none to read', async () => {
    api.getLiveSummary.mockResolvedValueOnce(summary);
    expect(await liveSummaryAction(ID)).toEqual({ ok: true, summary });
    expect(api.getLiveSummary).toHaveBeenCalledWith(ID);
    // A 404 (not ended yet, not the host's), a failure and a body that is not one: no summary.
    api.getLiveSummary.mockRejectedValueOnce(new ApiError(404));
    expect(await liveSummaryAction(ID)).toEqual({ ok: false });
    api.getLiveSummary.mockRejectedValueOnce(new Error('network'));
    expect(await liveSummaryAction(ID)).toEqual({ ok: false });
    api.getLiveSummary.mockResolvedValueOnce({ duration: 'long' });
    expect(await liveSummaryAction(ID)).toEqual({ ok: false });
  });

  it('asks nothing of the API for an id that is not one', async () => {
    api.getLiveSummary.mockClear();
    expect(await liveSummaryAction('x')).toEqual({ ok: false });
    expect(await liveSummaryAction(undefined)).toEqual({ ok: false });
    expect(api.getLiveSummary).not.toHaveBeenCalled();
  });
});

describe('Scheduled Live Server Actions', () => {
  const at = '2027-01-10T20:00:00.000Z';

  it('create sends the title trimmed and the instant, and answers the saved one', async () => {
    api.createLiveSchedule.mockResolvedValue({ id: ID, title: 'Hola', startsAt: at });
    expect(await createScheduleAction('en', { title: '  Hola ', startsAt: at })).toEqual({
      ok: true,
      item: { id: ID, title: 'Hola', startsAt: at },
    });
    expect(api.createLiveSchedule).toHaveBeenCalledWith({ title: 'Hola', startsAt: at });
  });

  it('create leaves the title out when it is empty', async () => {
    api.createLiveSchedule.mockResolvedValue({ id: ID, title: '', startsAt: at });
    await createScheduleAction('en', { title: '   ', startsAt: at });
    expect(api.createLiveSchedule).toHaveBeenCalledWith({ startsAt: at });
  });

  it.each([null, 'x', 5, {}, { startsAt: 'not a time' }, { startsAt: at, title: 5 }])(
    'create(%j) answers on the time or the title and calls nothing',
    async (bad) => {
      const result = await createScheduleAction('en', bad);
      expect(result.ok).toBe(false);
      expect(api.createLiveSchedule).not.toHaveBeenCalled();
    },
  );

  it('create tells the field that the API refused, and the start’s own refusals', async () => {
    api.createLiveSchedule.mockRejectedValueOnce(
      new ApiError(400, { errors: [{ path: 'startsAt', message: 'x' }] }),
    );
    expect(await createScheduleAction('en', { startsAt: at })).toEqual({
      ok: false,
      field: 'startsAt',
      message: 'Swipe.live.schedule.timeRange',
    });
    api.createLiveSchedule.mockRejectedValueOnce(
      new ApiError(400, { errors: [{ path: 'title', message: 'x' }] }),
    );
    expect(await createScheduleAction('en', { startsAt: at })).toMatchObject({
      field: 'title',
      message: 'Swipe.live.errors.titleForbidden',
    });
    api.createLiveSchedule.mockRejectedValueOnce(new ApiError(403));
    expect(await createScheduleAction('en', { startsAt: at })).toMatchObject({
      message: 'Swipe.live.errors.cannotStart',
    });
    api.createLiveSchedule.mockRejectedValueOnce(new ApiError(500));
    expect(await createScheduleAction('en', { startsAt: at })).toMatchObject({
      message: 'Swipe.live.errors.generic',
    });
  });

  it('create answers a message, never a rejection, when the network drops', async () => {
    api.createLiveSchedule.mockRejectedValue(new TypeError('fetch failed'));
    expect(await createScheduleAction('en', { startsAt: at })).toEqual({
      ok: false,
      message: 'Swipe.live.errors.generic',
    });
  });

  it('update says the schedule is gone on a 404 (already started)', async () => {
    api.updateLiveSchedule.mockRejectedValue(new ApiError(404));
    expect(await updateScheduleAction('en', ID, { title: 'x', startsAt: at })).toEqual({
      ok: false,
      gone: true,
      message: 'Swipe.live.schedule.gone',
    });
    expect(await updateScheduleAction('en', 'not-an-id', { startsAt: at })).toMatchObject({
      gone: true,
    });
  });

  it('update sends the time only when it is given, so a title alone can be saved at any moment', async () => {
    api.updateLiveSchedule.mockResolvedValue({ id: ID, title: 'x', startsAt: at });
    await updateScheduleAction('en', ID, { title: 'x' });
    expect(api.updateLiveSchedule).toHaveBeenCalledWith(ID, { title: 'x' });
    expect(await updateScheduleAction('en', ID, { startsAt: 'nope' })).toMatchObject({
      ok: false,
      field: 'startsAt',
    });
  });

  it('update sends an empty title so that it can be cleared', async () => {
    api.updateLiveSchedule.mockResolvedValue({ id: ID, title: '', startsAt: at });
    await updateScheduleAction('en', ID, { title: '', startsAt: at });
    expect(api.updateLiveSchedule).toHaveBeenCalledWith(ID, { title: '', startsAt: at });
  });

  it('delete and the lists answer ok false, not a rejection, when the network drops', async () => {
    api.deleteLiveSchedule.mockRejectedValue(new TypeError('fetch failed'));
    api.listMyLiveSchedules.mockRejectedValue(new TypeError('fetch failed'));
    api.listLiveScheduleCards.mockRejectedValue(new TypeError('fetch failed'));
    expect(await deleteScheduleAction(ID)).toEqual({ ok: false });
    expect(await mySchedulesAction()).toEqual({ ok: false });
    expect(await scheduleCardsAction('c1')).toEqual({ ok: false });
  });

  it('delete asks for nothing when the id is not one', async () => {
    expect(await deleteScheduleAction('x')).toEqual({ ok: false });
    expect(api.deleteLiveSchedule).not.toHaveBeenCalled();
  });

  it('the lists pass a cursor through, and refuse one that is not a cursor', async () => {
    api.listLiveScheduleCards.mockResolvedValue({ items: [], next: null });
    expect(await scheduleCardsAction('2027-01-10T20:00:00.000Z_' + ID)).toEqual({
      ok: true,
      items: [],
      next: null,
    });
    expect(api.listLiveScheduleCards).toHaveBeenCalledWith('2027-01-10T20:00:00.000Z_' + ID);
    expect(await scheduleCardsAction('../../x?y')).toEqual({ ok: false });
    expect(await mySchedulesAction({})).toEqual({ ok: false });
  });

  it('a reminder is asked and taken back, and a 404 says the card is gone', async () => {
    api.setLiveReminder.mockResolvedValue(undefined);
    expect(await reminderAction(ID, true)).toEqual({ ok: true });
    expect(api.setLiveReminder).toHaveBeenCalledWith(ID, true);
    expect(await reminderAction(ID, false)).toEqual({ ok: true });
    expect(api.setLiveReminder).toHaveBeenLastCalledWith(ID, false);
    api.setLiveReminder.mockRejectedValueOnce(new ApiError(404));
    expect(await reminderAction(ID, true)).toEqual({ ok: false, gone: true });
    api.setLiveReminder.mockRejectedValueOnce(new TypeError('fetch failed'));
    expect(await reminderAction(ID, true)).toEqual({ ok: false, gone: false });
    expect(await reminderAction('x', true)).toEqual({ ok: false, gone: false });
  });
});
