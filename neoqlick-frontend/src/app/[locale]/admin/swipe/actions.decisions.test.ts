import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addNowCityAction,
  appealDecisionAction,
  flashModAction,
  heldCaseAction,
  highlightModAction,
  liveModAction,
  nowModAction,
  photoAction,
  reportAction,
  reportExtraAction,
  takedownAction,
} from './actions';

const api = vi.hoisted(() => {
  const calls: string[] = [];
  const spy = (name: string) => async () => {
    calls.push(name);
  };
  return { calls, spy };
});

vi.mock('@/lib/api/swipe', async (original) => {
  const real = await original<object>();
  return {
    ...real,
    actOnSwipeReport: api.spy('actOnSwipeReport'),
    approveSwipePhoto: api.spy('approveSwipePhoto'),
    decideSwipeTakedown: api.spy('decideSwipeTakedown'),
    dismissSwipeReport: api.spy('dismissSwipeReport'),
    hideSwipePhoto: api.spy('hideSwipePhoto'),
    rejectSwipePhoto: api.spy('rejectSwipePhoto'),
  };
});
vi.mock('@/lib/api/swipe-social', async (original) => {
  const real = await original<object>();
  return {
    ...real,
    acceptAdminAppeal: api.spy('acceptAdminAppeal'),
    addAdminNowCity: api.spy('addAdminNowCity'),
    confirmAdminReport: api.spy('confirmAdminReport'),
    decideAdminHeldCase: api.spy('decideAdminHeldCase'),
    endAdminLive: api.spy('endAdminLive'),
    endAdminNow: api.spy('endAdminNow'),
    hideAdminFlash: api.spy('hideAdminFlash'),
    hideAdminHighlight: api.spy('hideAdminHighlight'),
    unhideAdminHighlight: api.spy('unhideAdminHighlight'),
    markAdminLiveReviewed: api.spy('markAdminLiveReviewed'),
    markAdminNowReviewed: api.spy('markAdminNowReviewed'),
    markAdminReportAuthorities: api.spy('markAdminReportAuthorities'),
    preserveAdminFlash: api.spy('preserveAdminFlash'),
    preserveAdminHeldCase: api.spy('preserveAdminHeldCase'),
    rejectAdminAppeal: api.spy('rejectAdminAppeal'),
    releaseAdminFlash: api.spy('releaseAdminFlash'),
    removeAdminFlash: api.spy('removeAdminFlash'),
    restoreAdminFlash: api.spy('restoreAdminFlash'),
    reviewAdminFlash: api.spy('reviewAdminFlash'),
  };
});
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
// The text is the key, so a test sees which of them was chosen.
vi.mock('next-intl/server', () => ({
  getTranslations:
    async ({ namespace }: { namespace: string }) =>
    (key: string) =>
      `${namespace}.${key}`,
}));

const ID = '0b1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5b';
const init = { status: 'idle' } as never;
const form = (decision?: string) => {
  const data = new FormData();
  if (decision !== undefined) data.set('decision', decision);
  return data;
};

beforeEach(() => {
  api.calls.length = 0;
});

type Case = [string, (data: FormData) => Promise<unknown>, string[]];

const CASES: Case[] = [
  ['photo', (d) => photoAction('en', ID, init, d), ['approve', 'hide', 'reject']],
  ['report', (d) => reportAction('en', ID, init, d), ['act', 'dismiss']],
  ['report extra', (d) => reportExtraAction('en', ID, init, d), ['confirm', 'authorities']],
  ['takedown', (d) => takedownAction('en', ID, init, d), ['remove', 'close']],
  [
    'flash',
    (d) => flashModAction('en', ID, init, d),
    ['reviewed', 'hide', 'restore', 'release', 'remove', 'preserveOn', 'preserveOff'],
  ],
  ['Destacado', (d) => highlightModAction('en', ID, init, d), ['hide', 'unhide']],
  ['appeal', (d) => appealDecisionAction('en', ID, init, d), ['accept', 'reject']],
  [
    'held case',
    (d) => heldCaseAction('en', ID, init, d),
    ['REMOVE', 'NO_ACTION', 'preserveOn', 'preserveOff'],
  ],
  ['Now', (d) => nowModAction('en', ID, init, d), ['reviewed', 'end']],
  ['Live', (d) => liveModAction('en', ID, init, d), ['reviewed', 'end']],
];

describe.each(CASES)('the %s decision', (_name, act, valid) => {
  it.each([undefined, '', 'nonsense', 'REMOVE ', 'Remove', 'delete-everything'])(
    'does nothing and says so for %j',
    async (value) => {
      // 'REMOVE' and 'remove' are each valid for one action only.
      if (value !== undefined && valid.includes(value)) return;
      const state = await act(form(value));
      expect(state).toEqual({ status: 'error', message: 'Admin.errors.unknownDecision' });
      expect(api.calls).toEqual([]);
    },
  );

  it('does each decision its buttons send', async () => {
    for (const decision of valid) {
      api.calls.length = 0;
      const data = form(decision);
      data.set('answer', 'ok');
      const state = await act(data);
      expect(state, decision).toMatchObject({ status: 'success' });
      expect(api.calls, decision).toHaveLength(1);
    }
  });
});

describe('the Destacado decision reaches the right route', () => {
  it.each([
    ['hide', 'hideAdminHighlight'],
    ['unhide', 'unhideAdminHighlight'],
  ])('%s calls only %s', async (decision, call) => {
    await highlightModAction('en', ID, init, form(decision));
    expect(api.calls).toEqual([call]);
  });
});

describe('other inputs of the same actions', () => {
  it('a Now city without a name is refused with a key, not English text', async () => {
    const data = new FormData();
    data.set('countryCode', 'ES');
    expect(await addNowCityAction('en', init, data)).toEqual({
      status: 'error',
      message: 'Admin.errors.invalidInput',
    });
    expect(api.calls).toEqual([]);
  });
});
