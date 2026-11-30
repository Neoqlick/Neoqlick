import { describe, expect, it, vi } from 'vitest';
import type { Db } from './adult-app-store.js';
import { lockPair } from './pair-lock.js';

/** The key the lock was asked for: the template's one parameter. */
async function keyOf(a: string, b: string): Promise<unknown> {
  const executeRaw = vi.fn().mockResolvedValue(1);
  await lockPair({ $executeRaw: executeRaw } as unknown as Db, a, b);
  expect(executeRaw).toHaveBeenCalledTimes(1);
  return executeRaw.mock.calls[0]![1];
}

describe('lockPair', () => {
  it('asks for the same lock whatever the order of the two people (no deadlock)', async () => {
    expect(await keyOf('b', 'a')).toBe(await keyOf('a', 'b'));
  });

  it('asks for different locks for different pairs', async () => {
    expect(await keyOf('a', 'b')).not.toBe(await keyOf('a', 'c'));
  });
});
