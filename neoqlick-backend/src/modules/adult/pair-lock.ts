import type { Db } from './adult-app-store.js';

/**
 * Takes, until the transaction ends, the lock that a block and anything creating a tie between the
 * same two people (a match, a conversation, an album grant, a like, a message) share (architecture
 * 7). The key is the ordered pair, so the order of the arguments never matters, and each operation
 * takes this one lock only, so two of them can never wait for each other.
 */
export async function lockPair(db: Db, a: string, b: string): Promise<void> {
  const [first, second] = a < b ? [a, b] : [b, a];
  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`neoqlick:pair:${first}:${second}`}, 0))`;
}
