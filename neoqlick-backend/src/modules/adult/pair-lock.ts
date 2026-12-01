import type { Db } from './adult-app-store.js';

/**
 * Takes, until the transaction ends, the lock that a block and anything creating a tie between the
 * same two people (a match, a conversation, an album grant, a like, a message) share (architecture
 * 7). The key is the ordered pair, so the order of the arguments never matters. Each operation
 * takes this one pair lock first, and then its row locks in the one order of architecture 6.2.1.5
 * (the accounts, the profile, the Flashes), so two of them can never wait for each other.
 */
export async function lockPair(db: Db, a: string, b: string): Promise<void> {
  const [first, second] = a < b ? [a, b] : [b, a];
  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`neoqlick:pair:${first}:${second}`}, 0))`;
}
