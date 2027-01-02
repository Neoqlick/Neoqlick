import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';

const api = vi.hoisted(() => ({
  startCall: vi.fn(),
  getCurrentCall: vi.fn(),
  acceptCall: vi.fn(),
  declineCall: vi.fn(),
  cancelCall: vi.fn(),
  endCall: vi.fn(),
  blockCallPerson: vi.fn(),
  getCallToken: vi.fn(),
  reportCall: vi.fn(),
}));
vi.mock('@/lib/api/calls', () => ({
  ...api,
  CALL_REPORT_REASONS: {
    swipe: ['MINOR', 'NON_CONSENSUAL', 'ILLEGAL', 'HARASSMENT', 'SPAM', 'OTHER'],
    cruising: ['MINOR', 'NON_CONSENSUAL', 'ILLEGAL', 'DANGER', 'HARASSMENT', 'SPAM', 'OTHER'],
  },
}));

import { callActions } from './call-actions';

const ID = '7b2f6f39-7a43-4f0d-9e2c-5d3b1a9c1e11';

beforeEach(() => vi.clearAllMocks());

describe('starting a call', () => {
  it('names the app by the folder of the actions, never by what the browser sends', async () => {
    api.startCall.mockResolvedValue({ id: ID, state: 'RINGING', ringExpiresAt: 'soon' });
    await callActions('swipe').start({ tieId: ID, app: 'CRUISING' });
    expect(api.startCall).toHaveBeenLastCalledWith({ app: 'SWIPE', matchId: ID });
    await callActions('cruising').start({ tieId: ID, app: 'SWIPE' });
    expect(api.startCall).toHaveBeenLastCalledWith({ app: 'CRUISING', conversationId: ID });
  });

  it('refuses what is not an id before the API hears of it', async () => {
    expect(await callActions('swipe').start({ tieId: 'x' })).toEqual({
      ok: false,
      error: 'notAllowed',
    });
    expect(api.startCall).not.toHaveBeenCalled();
  });

  it.each([
    [new ApiError(409, { code: 'CALL_IN_PROGRESS' }), 'busy'],
    [new ApiError(429), 'later'],
    [new ApiError(503, { code: 'CALL_CAPACITY' }), 'unavailable'],
    [new ApiError(404), 'notAllowed'],
    [new Error('network'), 'failed'],
  ])('says %#: %s', async (error, expected) => {
    api.startCall.mockRejectedValue(error);
    expect(await callActions('swipe').start({ tieId: ID })).toEqual({
      ok: false,
      error: expected,
    });
  });
});

describe('the calls that answer with nothing', () => {
  it('passes the id and says ok', async () => {
    api.acceptCall.mockResolvedValue(undefined);
    expect(await callActions('swipe').accept({ id: ID })).toEqual({ ok: true });
    expect(api.acceptCall).toHaveBeenCalledWith(ID);
  });

  it('says the call is over when it is', async () => {
    api.acceptCall.mockRejectedValue(new ApiError(409, { code: 'CALL_ENDED' }));
    expect(await callActions('swipe').accept({ id: ID })).toEqual({ ok: false, error: 'ended' });
    api.endCall.mockRejectedValue(new ApiError(404));
    expect(await callActions('swipe').end({ id: ID })).toEqual({ ok: false, error: 'ended' });
  });

  it('does not take an id that is not one', async () => {
    expect(await callActions('swipe').decline({ id: '../x' })).toEqual({
      ok: false,
      error: 'ended',
    });
    expect(api.declineCall).not.toHaveBeenCalled();
  });
});

describe('the token', () => {
  it('hands the page the address and the token, nothing else of the answer', async () => {
    api.getCallToken.mockResolvedValue({
      media: { url: 'wss://rtc.example', token: 't' },
      expiresIn: 120,
    });
    expect(await callActions('cruising').token({ id: ID })).toEqual({
      ok: true,
      url: 'wss://rtc.example',
      token: 't',
    });
  });
});

describe('the report', () => {
  it('takes the reasons of its own app only', async () => {
    api.reportCall.mockResolvedValue(undefined);
    expect(await callActions('swipe').report({ id: ID, reason: 'DANGER' })).toEqual({
      ok: false,
      error: 'failed',
    });
    expect(await callActions('cruising').report({ id: ID, reason: 'DANGER', block: true })).toEqual(
      {
        ok: true,
      },
    );
    expect(api.reportCall).toHaveBeenCalledWith(ID, { reason: 'DANGER', block: true });
  });

  it('cuts the details to what the API takes', async () => {
    expect(
      await callActions('swipe').report({ id: ID, reason: 'OTHER', details: 'x'.repeat(1001) }),
    ).toEqual({ ok: false, error: 'failed' });
  });
});

describe('the open call', () => {
  it('reads it for the app of the actions', async () => {
    api.getCurrentCall.mockResolvedValue(null);
    expect(await callActions('cruising').current()).toEqual({ ok: true, call: null });
    expect(api.getCurrentCall).toHaveBeenCalledWith('cruising');
  });
});
