import { beforeEach, describe, expect, it, vi } from 'vitest';

const sent = vi.hoisted(() => ({
  calls: [] as { path: string; options: Record<string, unknown> }[],
  answer: undefined as unknown,
}));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => new Headers(),
}));
vi.mock('./client', () => ({
  apiFetch: async (path: string, options: Record<string, unknown> = {}) => {
    sent.calls.push({ path, options });
    return sent.answer;
  },
}));

import { listSwipeMessages, readSwipeMessages, shareLiveInChat } from './swipe';

const MATCH = '22222222-2222-4222-8222-222222222222';
const LIVE = '11111111-1111-4111-8111-111111111111';

beforeEach(() => {
  sent.calls = [];
});

describe('the messages of a chat and the cards of its shared Lives', () => {
  it('reads the items and the cards, also from a read after a message', async () => {
    const card = { messageId: 'm', state: 'unavailable' };
    sent.answer = { items: [{ id: 'm', text: '', liveShare: true }], cards: [card] };
    expect(await readSwipeMessages(MATCH, 'since')).toEqual({
      items: [{ id: 'm', text: '', liveShare: true }],
      cards: [card],
    });
    expect(sent.calls[0]).toMatchObject({
      path: `/swipe/matches/${MATCH}/messages`,
      options: { query: { after: 'since' }, auth: 'required' },
    });
  });

  it('has no cards from an API that sends none, and listSwipeMessages stays the items', async () => {
    sent.answer = { items: [{ id: 'm', text: 'hi' }] };
    expect(await readSwipeMessages(MATCH)).toEqual({ items: [{ id: 'm', text: 'hi' }], cards: [] });
    expect(await listSwipeMessages(MATCH)).toEqual([{ id: 'm', text: 'hi' }]);
  });

  it('shares a Live with the id alone: no text, no Flash', async () => {
    sent.answer = { id: 'x', liveShare: true };
    await shareLiveInChat(MATCH, LIVE);
    expect(sent.calls[0]).toMatchObject({
      path: `/swipe/matches/${MATCH}/messages`,
      options: { method: 'POST', body: { liveId: LIVE } },
    });
  });
});
