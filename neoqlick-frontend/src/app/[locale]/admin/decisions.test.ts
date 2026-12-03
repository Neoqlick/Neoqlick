import { beforeEach, describe, expect, it, vi } from 'vitest';
import { verificationAction } from './adult/actions';
import {
  mediaAction,
  reportAction as cruisingReportAction,
  roomMuteAction,
  spotAction,
  takedownAction as cruisingTakedownAction,
} from './cruising/actions';
import { bulkReportsAction, resolveAppealAction } from './videochat/actions';

const api = vi.hoisted(() => {
  const calls: string[] = [];
  const spy = (name: string) => async () => {
    calls.push(name);
    return { done: 1, skipped: 0 };
  };
  return { calls, spy };
});

vi.mock('@/lib/api/cruising', async (original) => ({
  ...(await original<object>()),
  actOnCruisingReport: api.spy('actOnCruisingReport'),
  approveCruisingSpot: api.spy('approveCruisingSpot'),
  decideCruisingTakedown: api.spy('decideCruisingTakedown'),
  dismissCruisingReport: api.spy('dismissCruisingReport'),
  hideCruisingSpot: api.spy('hideCruisingSpot'),
  markCruisingMediaReviewed: api.spy('markCruisingMediaReviewed'),
  rejectCruisingSpot: api.spy('rejectCruisingSpot'),
  removeCruisingMedia: api.spy('removeCruisingMedia'),
  setAdminCruisingRoomMute: api.spy('setAdminCruisingRoomMute'),
}));
vi.mock('@/lib/api/adult', async (original) => ({
  ...(await original<object>()),
  decideAdultVerification: api.spy('decideAdultVerification'),
}));
vi.mock('@/lib/api/videochat', async (original) => ({
  ...(await original<object>()),
  bulkVideochatReports: api.spy('bulkVideochatReports'),
  resolveVideochatAppeal: api.spy('resolveVideochatAppeal'),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('next-intl/server', () => ({
  getTranslations:
    async ({ namespace }: { namespace: string }) =>
    (key: string) =>
      `${namespace}.${key}`,
}));

const ID = '0b1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5b';
const init = { status: 'idle' } as never;
const form = (name: string, value?: string) => {
  const data = new FormData();
  if (value !== undefined) data.set(name, value);
  data.set('reason', 'a reason that is long enough');
  data.set('ids', ID);
  data.set('suspend', '24h');
  return data;
};

beforeEach(() => {
  api.calls.length = 0;
});

type Case = [string, (data: FormData) => Promise<unknown>, string, string[]];

const CASES: Case[] = [
  [
    'cruising spot',
    (d) => spotAction('en', ID, init, d),
    'decision',
    ['approve', 'hide', 'reject'],
  ],
  [
    'cruising report',
    (d) => cruisingReportAction('en', ID, init, d),
    'decision',
    ['act', 'dismiss'],
  ],
  [
    'cruising takedown',
    (d) => cruisingTakedownAction('en', ID, init, d),
    'decision',
    ['remove', 'close'],
  ],
  ['cruising media', (d) => mediaAction('en', ID, init, d), 'decision', ['reviewed', 'remove']],
  ['cruising room mute', (d) => roomMuteAction('en', ID, init, d), 'decision', ['mute', 'unmute']],
  [
    'adult verification',
    (d) => verificationAction('en', ID, init, d),
    'decision',
    ['approve', 'reject'],
  ],
  [
    'videochat appeal',
    (d) => resolveAppealAction('en', ID, init, d),
    'decision',
    ['accept', 'reject'],
  ],
  ['videochat bulk', (d) => bulkReportsAction('en', init, d), 'bulkAction', ['suspend', 'dismiss']],
];

describe.each(CASES)('the %s decision', (_name, act, field, valid) => {
  it.each([undefined, '', 'nonsense', 'APPROVE'])(
    'does nothing and says so for %j',
    async (value) => {
      expect(await act(form(field, value))).toEqual({
        status: 'error',
        message: 'Admin.errors.unknownDecision',
      });
      expect(api.calls).toEqual([]);
    },
  );

  it('accepts each value its buttons send', async () => {
    for (const value of valid) {
      api.calls.length = 0;
      const state = await act(form(field, value));
      expect(state, value).not.toMatchObject({ message: 'Admin.errors.unknownDecision' });
    }
  });
});
