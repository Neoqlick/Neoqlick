import { describe, expect, it, vi } from 'vitest';
import { CallsRepository } from '../calls/calls.repository.js';
import { SwipeRepository } from './swipe.repository.js';

const match = { id: 'match-1', userAId: 'a', userBId: 'b' } as never;
const NOW = new Date('2026-12-24T12:00:00Z');

/** A database that records what the repository asks of the message table. */
function database(over: Record<string, unknown> = {}) {
  const message = {
    groupBy: vi.fn(async () => [{ senderId: 'a', _count: { _all: 2 } }]),
    findMany: vi.fn(async () => [] as unknown[]),
    create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'new', ...data })),
  };
  const tx = {
    $executeRaw: vi.fn(async () => 1),
    swipeBlock: { count: vi.fn(async () => 0) },
    swipeMatch: { count: vi.fn(async () => 1), update: vi.fn(async () => ({})) },
    swipeLiveStream: { count: vi.fn(async () => 1) },
    swipeMessage: message,
    ...over,
  };
  const prisma = {
    swipeMessage: message,
    $transaction: vi.fn(async (run: (tx: unknown) => unknown) => run(tx)),
  };
  return { prisma, tx, message };
}

describe('what a shared Live counts for in the chat', () => {
  it('messageCounts leaves shares out: sharing never unlocks contact details', async () => {
    const db = database();
    const counts = await new SwipeRepository(db.prisma as never).messageCounts('match-1');
    expect(db.message.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({ where: { matchId: 'match-1', liveShare: false } }),
    );
    expect(counts.get('a')).toBe(2);
  });

  it('writersOf leaves shares out: a share is not having written for a call', async () => {
    const db = database();
    db.message.findMany.mockResolvedValue([{ senderId: 'a' }]);
    const writers = await new CallsRepository(db.prisma as never).writersOf(
      db.prisma as never,
      'SWIPE',
      'match-1',
    );
    expect(db.message.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { matchId: 'match-1', liveShare: false } }),
    );
    expect([...writers]).toEqual(['a']);
  });
});

describe('SwipeRepository.recentShares', () => {
  it('is the shares among the last 100 messages, oldest first', async () => {
    const db = database();
    db.message.findMany.mockResolvedValue([
      { id: 'c', liveId: 'l2', liveShare: true },
      { id: 'b', liveId: null, liveShare: false },
      { id: 'a', liveId: null, liveShare: true },
    ]);
    const shares = await new SwipeRepository(db.prisma as never).recentShares('match-1');
    expect(db.message.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { matchId: 'match-1' }, take: 100 }),
    );
    expect(shares).toEqual([
      { id: 'a', liveId: null },
      { id: 'c', liveId: 'l2' },
    ]);
  });
});

describe('SwipeRepository.addMessage with a Live', () => {
  it('saves the id and the mark, in the same transaction as the chat’s checks', async () => {
    const db = database();
    const saved = await new SwipeRepository(db.prisma as never).addMessage(
      match,
      'a',
      '',
      NOW,
      undefined,
      'live-1',
    );
    expect(db.tx.swipeLiveStream.count).toHaveBeenCalledWith({ where: { id: 'live-1' } });
    expect(db.message.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ text: '', liveId: 'live-1', liveShare: true }),
    });
    expect(saved).toMatchObject({ id: 'new' });
  });

  it('saves nothing for a Live whose row went before the insert', async () => {
    const db = database();
    db.tx.swipeLiveStream.count.mockResolvedValue(0);
    const saved = await new SwipeRepository(db.prisma as never).addMessage(
      match,
      'a',
      '',
      NOW,
      undefined,
      'live-1',
    );
    expect(saved).toBe('LIVE_GONE');
    expect(db.message.create).not.toHaveBeenCalled();
  });

  it('a block wins over everything: the pair is checked before the Live', async () => {
    const db = database();
    db.tx.swipeBlock.count.mockResolvedValue(1);
    const saved = await new SwipeRepository(db.prisma as never).addMessage(
      match,
      'a',
      '',
      NOW,
      undefined,
      'live-1',
    );
    expect(saved).toBeNull();
    expect(db.tx.swipeLiveStream.count).not.toHaveBeenCalled();
  });

  it('a plain message touches no Live', async () => {
    const db = database();
    await new SwipeRepository(db.prisma as never).addMessage(match, 'a', 'hi', NOW);
    expect(db.tx.swipeLiveStream.count).not.toHaveBeenCalled();
    const data = db.message.create.mock.calls[0]![0].data;
    expect(data).not.toHaveProperty('liveId');
    expect(data).not.toHaveProperty('liveShare');
  });
});
