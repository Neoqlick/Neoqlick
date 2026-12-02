import type { Db } from './adult-app-store.js';

/**
 * Takes, until the transaction ends, the lock that a block and anything creating a tie between the
 * same two people (a match, a conversation, an album grant, a like, a message) share. The key is the ordered pair, so the order of the arguments never matters. Each operation
 * takes this one pair lock first, and then its row locks in the one order
 * (the accounts, the profile, the Flashes), so two of them can never wait for each other.
 */
export async function lockPair(db: Db, a: string, b: string): Promise<void> {
  const [first, second] = a < b ? [a, b] : [b, a];
  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`neoqlick:pair:${first}:${second}`}, 0))`;
}

/**
 * The second step of the one lock order, for a transaction about two
 * people: their account rows in id order, `FOR KEY SHARE` (the lock the foreign keys take anyway),
 * so an account's deletion waits for the transaction and never the other way round. False when one
 * of them no longer exists: the caller answers "not found" and writes nothing.
 */
export async function lockAccounts(db: Db, a: string, b: string): Promise<boolean> {
  const rows = await db.$queryRaw<
    { id: string }[]
  >`SELECT id FROM users WHERE id IN (${a}::uuid, ${b}::uuid) ORDER BY id FOR KEY SHARE`;
  return rows.length === (a === b ? 1 : 2);
}

/** True when an error (or its cause chain) is a PostgreSQL deadlock or Prisma write conflict. */
export function isDeadlockError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as { code?: unknown; cause?: unknown; meta?: { code?: unknown } };
  if (record.code === '40P01' || record.code === 'P2034') return true;
  if (record.meta?.code === '40P01') return true;
  return record.cause ? isDeadlockError(record.cause) : false;
}

/** True when an error (or its cause chain) is a PostgreSQL foreign key violation. */
export function isForeignKeyError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as { code?: unknown; cause?: unknown; meta?: { code?: unknown } };
  if (record.code === '23503' || record.code === 'P2003') return true;
  if (record.meta?.code === '23503') return true;
  return record.cause ? isForeignKeyError(record.cause) : false;
}

/** Retries a transaction or statement up to `maxAttempts` times on transient PostgreSQL deadlocks. */
export async function withDeadlockRetry<T>(fn: () => Promise<T>, maxAttempts = 4): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (attempt >= maxAttempts || !isDeadlockError(error)) throw error;
    }
  }
}
