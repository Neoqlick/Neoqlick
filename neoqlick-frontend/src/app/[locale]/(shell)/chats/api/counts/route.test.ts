import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { OPTIONAL_SESSION_PATH, PROTECTED_PATH } from '@/lib/auth/constants';
import { GET } from './route';

const api = vi.hoisted(() => ({ unread: vi.fn(), chats: vi.fn(), shell: true }));
vi.mock('@/lib/api/notifications', () => ({ getUnreadCounts: api.unread }));
vi.mock('@/lib/shell-request', () => ({
  onShellHost: async () => api.shell,
  chatsUnreadPoll: api.chats,
}));

beforeEach(() => {
  api.shell = true;
  api.unread
    .mockReset()
    .mockResolvedValue({ total: 5, apps: { CRUISING: 2, SWIPE: 3, VIDEOCHAT: 0 } });
  api.chats.mockReset().mockResolvedValue(4);
});

describe('the counts of the app host’s header', () => {
  it('are two numbers, private, and say of no app that the person has entered it', async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ app: 5, chats: 4 });
  });

  it('keep the bell going when the chats could not be counted', async () => {
    api.chats.mockRejectedValue(new ApiError(429));
    expect(await (await GET()).json()).toEqual({ app: 5, chats: null });
  });

  it.each([
    [401, 401],
    [429, 429],
    [500, 502],
  ])('answer a refusal of %i with %i', async (status, answered) => {
    api.unread.mockRejectedValue(new ApiError(status));
    const response = await GET();
    expect(response.status).toBe(answered);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('are the app host’s only', async () => {
    api.shell = false;
    expect((await GET()).status).toBe(404);
    expect(api.unread).not.toHaveBeenCalled();
  });

  it('refresh a session that is about to end and send nobody to sign in', () => {
    expect(OPTIONAL_SESSION_PATH.test('/es/chats/api/counts')).toBe(true);
    expect(PROTECTED_PATH.test('/es/chats/api/counts')).toBe(false);
  });
});
