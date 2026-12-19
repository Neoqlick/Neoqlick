import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { liftAction as cruisingLift } from './cruising/actions';
import { liftAction as swipeLift } from './swipe/actions';
import { liftSuspensionAction as videochatLift, resolveAppealAction } from './videochat/actions';

const api = vi.hoisted(() => {
  const state = { error: null as unknown, calls: [] as string[] };
  const answer = (name: string) => async () => {
    state.calls.push(name);
    if (state.error) throw state.error;
  };
  return { state, answer };
});
vi.mock('@/lib/api/cruising', async (original) => ({
  ...(await original<object>()),
  liftCruisingSuspension: api.answer('cruising'),
}));
vi.mock('@/lib/api/swipe', async (original) => ({
  ...(await original<object>()),
  liftSwipeSuspension: api.answer('swipe'),
}));
vi.mock('@/lib/api/videochat', async (original) => ({
  ...(await original<object>()),
  liftVideochatSuspension: api.answer('videochat'),
  resolveVideochatAppeal: api.answer('appeal'),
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
const form = (fields: Record<string, string> = {}) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};

const HOLD = { code: 'AUTHORITY_HOLD_CONFIRMATION_REQUIRED', detail: 'Confirm that...' };

beforeEach(() => {
  api.state.calls.length = 0;
  api.state.error = null;
});

/** A possible minor reported to the authorities is lifted from the Adult page, never from an app. */
describe.each([
  ['the Cruising lift button', () => cruisingLift('en', ID, init, form())],
  ['the Swipe lift button', () => swipeLift('en', ID, init, form())],
  ['the Videochat lift button', () => videochatLift('en', ID, init, form())],
  [
    'accepting a Videochat appeal',
    () => resolveAppealAction('en', ID, init, form({ decision: 'accept' })),
  ],
])('%s', (_name, press) => {
  it('points to the Adult page on the 400 of the held case, and the API detail is not shown', async () => {
    api.state.error = new ApiError(400, HOLD);
    const state = await press();
    expect(state).toMatchObject({ status: 'error', message: 'Admin.errors.authorityHold' });
  });

  it('keeps the plain refusals as they were', async () => {
    api.state.error = new ApiError(400, { detail: 'Something else' });
    const state = await press();
    expect(state).toMatchObject({ status: 'error', message: 'Something else' });
  });

  it('succeeds when nothing is refused', async () => {
    expect((await press()).status).toBe('success');
  });
});
