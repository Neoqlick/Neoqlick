import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import {
  grantCopyAction,
  holdQuarantineAction,
  liftAction,
  reportQuarantineAction,
  verificationAction,
} from './actions';

const api = vi.hoisted(() => {
  const state = {
    calls: [] as Array<[string, ...unknown[]]>,
    answer: (async () => undefined) as () => Promise<unknown>,
  };
  const spy =
    (name: string) =>
    async (...args: unknown[]) => {
      state.calls.push([name, ...args]);
      return state.answer();
    };
  return { state, spy };
});
vi.mock('@/lib/api/adult', async (original) => ({
  ...(await original<object>()),
  decideAdultVerification: api.spy('decide'),
  grantAdultVerificationCopy: api.spy('copy'),
  reportAdultQuarantine: api.spy('report'),
  holdAdultQuarantine: api.spy('hold'),
  liftAdultSuspension: api.spy('lift'),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT ${path}`);
  },
}));
vi.mock('next-intl/server', () => ({
  getTranslations:
    async ({ namespace }: { namespace: string }) =>
    (key: string) =>
      `${namespace}.${key}`,
}));

const ID = '0b1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5b';
const init = { status: 'idle' } as never;
function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

beforeEach(() => {
  api.state.calls.length = 0;
  api.state.answer = async () => undefined;
});

describe('deciding the verification photo', () => {
  it.each([
    ['approve', 'APPROVE'],
    ['minor', 'MINOR'],
  ])('%s sends the outcome %s with no note', async (decision, outcome) => {
    const state = await verificationAction('en', ID, init, form({ decision, note: 'ignored' }));
    expect(state.status).toBe('success');
    expect(api.state.calls).toEqual([['decide', ID, outcome, undefined]]);
  });

  it('rejects with the note the person receives', async () => {
    await verificationAction('en', ID, init, form({ decision: 'reject', note: '  Not a photo  ' }));
    expect(api.state.calls).toEqual([['decide', ID, 'REJECT', 'Not a photo']]);
  });

  it('refuses a rejection with no note, before asking the API', async () => {
    const state = await verificationAction('en', ID, init, form({ decision: 'reject', note: ' ' }));
    expect(state).toEqual({
      status: 'error',
      fieldErrors: { note: 'AdminAdult.queue.noteRequired' },
    });
    expect(api.state.calls).toHaveLength(0);
  });

  it('asks nothing for a decision it does not know', async () => {
    const state = await verificationAction('en', ID, init, form({ decision: 'delete' }));
    expect(state.status).toBe('error');
    expect(api.state.calls).toHaveLength(0);
  });
});

describe('the copy the member may see for 7 days', () => {
  it('asks the API for the person', async () => {
    expect((await grantCopyAction('en', ID, init, form({}))).status).toBe('success');
    expect(api.state.calls).toEqual([['copy', ID]]);
  });
});

describe('the quarantine', () => {
  it('records the reference of the report, trimmed', async () => {
    await reportQuarantineAction('en', ID, init, form({ authorityRef: ' AGENCY-1 ' }));
    expect(api.state.calls).toEqual([['report', ID, 'AGENCY-1']]);
  });

  it('refuses a report with no reference', async () => {
    const state = await reportQuarantineAction('en', ID, init, form({ authorityRef: '' }));
    expect(state).toMatchObject({
      status: 'error',
      fieldErrors: { authorityRef: expect.any(String) },
    });
    expect(api.state.calls).toHaveLength(0);
  });

  it('keeps the file through the end of the day chosen, with the note', async () => {
    await holdQuarantineAction('en', ID, init, form({ holdUntil: '2027-03-03', note: 'Police' }));
    expect(api.state.calls).toEqual([['hold', ID, '2027-03-03T23:59:59.000Z', 'Police']]);
  });

  it.each([
    ['no date', { holdUntil: '', note: 'x' }, 'holdUntil'],
    ['a date that is not one', { holdUntil: '2027-13-45', note: 'x' }, 'holdUntil'],
    ['a text instead of a date', { holdUntil: 'tomorrow', note: 'x' }, 'holdUntil'],
    ['no note', { holdUntil: '2027-03-03', note: '' }, 'note'],
  ])('refuses %s', async (_name, fields, field) => {
    const state = await holdQuarantineAction('en', ID, init, form(fields));
    expect(state).toMatchObject({ status: 'error', fieldErrors: { [field]: expect.any(String) } });
    expect(api.state.calls).toHaveLength(0);
  });
});

describe('lifting the shared suspension', () => {
  it('needs a reason', async () => {
    const state = await liftAction('en', ID, init, form({ reason: '' }));
    expect(state.status).toBe('error');
    expect(api.state.calls).toHaveLength(0);
  });

  it('confirms that no authority holds the photo only when the box is ticked', async () => {
    await liftAction('en', ID, init, form({ reason: 'Proven adult' }));
    await liftAction('en', ID, init, form({ reason: 'Proven adult', noAuthorityHold: 'on' }));
    expect(api.state.calls).toEqual([
      ['lift', ID, 'Proven adult', false],
      ['lift', ID, 'Proven adult', true],
    ]);
  });

  it('says to lift from this page when the API asks for the confirmation', async () => {
    api.state.answer = async () => {
      throw new ApiError(400, { code: 'AUTHORITY_HOLD_CONFIRMATION_REQUIRED', detail: 'raw' });
    };
    const state = await liftAction('en', ID, init, form({ reason: 'Proven adult' }));
    expect(state).toMatchObject({ status: 'error', message: expect.any(String) });
  });
});
