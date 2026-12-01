import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { SWIPE_TERMS_VERSION } from '@/lib/swipe-terms';
import { VIDEOCHAT_TERMS_VERSION } from '@/lib/videochat-terms';
import { onboardAction as cruisingEntry } from './cruising/actions';
import { onboardAction as swipeEntry } from './swipe/actions';
import { onboardAction as videochatEntry } from './videochat/room/actions';

const api = vi.hoisted(() => ({
  onboardCruising: vi.fn(),
  onboardSwipe: vi.fn(),
  onboardVideochat: vi.fn(),
}));
vi.mock('@/lib/api/cruising', async (original) => ({
  ...(await original<object>()),
  onboardCruising: api.onboardCruising,
}));
vi.mock('@/lib/api/swipe', async (original) => ({
  ...(await original<object>()),
  onboardSwipe: api.onboardSwipe,
}));
vi.mock('@/lib/api/videochat', async (original) => ({
  ...(await original<object>()),
  onboardVideochat: api.onboardVideochat,
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async ({ namespace }: { namespace: string }) => {
    return (key: string) => `${namespace}.${key}`;
  },
}));

/** An app's entry form: the rules, the consent and the terms' version; no date of birth. */
function form(overrides: Record<string, string> = {}, version = 'v1'): FormData {
  const data = new FormData();
  const fields: Record<string, string> = {
    locale: 'es',
    termsVersion: version,
    acceptTerms: 'on',
    consentSpecialData: 'on',
    ...overrides,
  };
  for (const [key, value] of Object.entries(fields)) {
    if (value) data.set(key, value);
  }
  return data;
}

const idle = { status: 'idle' } as const;
const incomplete = () =>
  new ApiError(409, {
    title: 'Conflict',
    code: 'ACCOUNT_INCOMPLETE',
    detail: 'Complete your account',
  });

const entries = [
  {
    app: 'cruising',
    run: cruisingEntry,
    call: api.onboardCruising,
    ns: 'Cruising.onboarding',
    version: 'v1',
    conflict: 'rulesChanged',
  },
  // Swipe and Videochat send their own constant, and a 409 means the API is on another version: try again.
  {
    app: 'swipe',
    run: swipeEntry,
    call: api.onboardSwipe,
    ns: 'Swipe.onboarding',
    version: SWIPE_TERMS_VERSION,
    conflict: 'tryAgain',
  },
  {
    app: 'videochat',
    run: videochatEntry,
    call: api.onboardVideochat,
    ns: 'Videochat.onboarding',
    version: VIDEOCHAT_TERMS_VERSION,
    conflict: 'tryAgain',
  },
] as const;

describe.each(entries)('the $app entry', ({ app, run, call, ns, version, conflict }) => {
  beforeEach(() => {
    call.mockReset();
  });

  it('sends the rules and the consent, and no date of birth', async () => {
    call.mockResolvedValue({});
    expect(await run(idle, form({}, version))).toEqual({ status: 'success' });
    expect(call).toHaveBeenCalledWith({
      acceptTerms: true,
      consentSpecialData: true,
      termsVersion: version,
    });
  });

  it('still asks for the rules and the special category consent', async () => {
    expect((await run(idle, form({ acceptTerms: '' }, version))).fieldErrors).toEqual({
      acceptTerms: `${ns}.mustAccept`,
    });
    expect((await run(idle, form({ consentSpecialData: '' }, version))).fieldErrors).toEqual({
      consentSpecialData: `${ns}.mustConsent`,
    });
    expect(call).not.toHaveBeenCalled();
  });

  it('sends an incomplete account to the account host’s completion page, naming the app', async () => {
    call.mockRejectedValue(incomplete());
    await expect(run(idle, form({}, version))).rejects.toThrow(
      `REDIRECT https://account.neoqlick.com/es/complete?app=${app}`,
    );
  });

  it('keeps the other refusals on the form', async () => {
    call.mockRejectedValueOnce(new ApiError(409, { title: 'Conflict' }));
    expect((await run(idle, form({}, version))).message).toBe(`${ns}.${conflict}`);
    call.mockRejectedValueOnce(new ApiError(500, {}));
    expect((await run(idle, form({}, version))).message).toBe(`${ns}.error`);
  });
});

describe('a Videochat entry page loaded before the rules changed', () => {
  it('cannot accept the new ones: it is told to read them, and nothing is sent', async () => {
    api.onboardVideochat.mockReset();
    for (const version of ['2026-11-17.1', '', '2026-12-01.2']) {
      expect(await videochatEntry(idle, form({}, version)), version).toEqual({
        status: 'error',
        message: 'Videochat.onboarding.rulesChanged',
      });
    }
    expect(api.onboardVideochat).not.toHaveBeenCalled();
  });
});
