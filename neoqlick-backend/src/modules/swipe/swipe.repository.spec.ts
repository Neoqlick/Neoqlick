import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { SwipeRepository } from './swipe.repository.js';

function build(transaction: (work: unknown) => Promise<unknown>) {
  const prisma = { $transaction: vi.fn(transaction) };
  return new SwipeRepository(prisma as unknown as PrismaService);
}

describe('SwipeRepository.createMatch', () => {
  it('is null for the same match made at the same moment (a unique violation)', async () => {
    const repository = build(() =>
      Promise.reject(Object.assign(new Error('dup'), { code: 'P2002' })),
    );
    expect(await repository.createMatch('a', 'b')).toBeNull();
  });

  it('throws every other error instead of hiding it', async () => {
    const down = new Error('connection lost');
    const repository = build(() => Promise.reject(down));
    await expect(repository.createMatch('a', 'b')).rejects.toBe(down);
    const refused = Object.assign(new Error('fk'), { code: 'P2003' });
    await expect(build(() => Promise.reject(refused)).createMatch('a', 'b')).rejects.toBe(refused);
  });
});
