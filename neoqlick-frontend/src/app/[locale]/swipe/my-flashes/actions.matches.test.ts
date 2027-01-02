import { beforeEach, describe, expect, it, vi } from 'vitest';

const matches = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('@/lib/api/swipe', async (original) => ({
  ...(await original<typeof import('@/lib/api/swipe')>()),
  listSwipeMatches: matches.read,
}));
vi.mock('@/lib/api/swipe-social', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/account-complete', () => ({ redirectToCompletion: () => {} }));
vi.mock('next-intl/server', () => ({ getTranslations: async () => (key: string) => key }));

import { listMatchNamesAction } from './actions';

beforeEach(() => {
  matches.read.mockReset();
});

describe('the people a mention can name', () => {
  it('are the usernames of the matches, once each and in order, and nothing else of them', async () => {
    matches.read.mockResolvedValue([
      { id: 'm1', partner: { nickname: 'zoe', photoId: 'p', verified: true } },
      { id: 'm2', partner: { nickname: 'ana' } },
      { id: 'm3', partner: { nickname: 'zoe' } },
    ]);
    expect(await listMatchNamesAction()).toEqual(['ana', 'zoe']);
  });

  it('are null when the API cannot be read, so the picker says so and offers to try again', async () => {
    matches.read.mockImplementation(async () => {
      throw new Error('down');
    });
    expect(await listMatchNamesAction()).toBeNull();
  });
});
