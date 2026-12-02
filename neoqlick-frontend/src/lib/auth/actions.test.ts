import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  tokens: {
    accessToken: undefined as string | undefined,
    refreshToken: undefined as string | undefined,
  },
  logoutCalls: [] as string[],
  logoutFails: false,
  cleared: 0,
  redirected: [] as string[],
}));

class Redirected extends Error {}

vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    state.redirected.push(to);
    throw new Redirected();
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next-intl/server', () => ({ getTranslations: vi.fn() }));
vi.mock('./session', () => ({
  getTokens: async () => state.tokens,
  clearAuthCookies: async () => {
    state.cleared += 1;
  },
}));
vi.mock('@/lib/api/auth', () => ({
  logout: async (refreshToken: string) => {
    state.logoutCalls.push(refreshToken);
    if (state.logoutFails) throw new Error('network');
  },
}));

import { logoutAction } from './actions';

beforeEach(() => {
  state.tokens = { accessToken: undefined, refreshToken: 'rt-123' };
  state.logoutCalls = [];
  state.logoutFails = false;
  state.cleared = 0;
  state.redirected = [];
});

describe('logoutAction', () => {
  it('calls POST /auth/logout with the refresh token even without an access token, clears cookies and redirects', async () => {
    const data = new FormData();
    data.set('locale', 'es');
    await expect(logoutAction(data)).rejects.toBeInstanceOf(Redirected);
    expect(state.logoutCalls).toEqual(['rt-123']);
    expect(state.cleared).toBe(1);
    expect(state.redirected).toEqual(['/es']);
  });

  it('still clears cookies and redirects when the API call fails', async () => {
    state.logoutFails = true;
    const data = new FormData();
    data.set('locale', 'en');
    await expect(logoutAction(data)).rejects.toBeInstanceOf(Redirected);
    expect(state.logoutCalls).toEqual(['rt-123']);
    expect(state.cleared).toBe(1);
    expect(state.redirected).toEqual(['/en']);
  });
});
