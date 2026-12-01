import type { ExecutionContext } from '@nestjs/common';
import type { ThrottlerOptions } from '@nestjs/throttler';

/** The name of the 24-hour throttler: only a route that sets it with `@Throttle({ day })` is counted. */
export const DAY_THROTTLER = 'day';

/** Whether the route asked for the 24-hour window (the throttler is skipped everywhere else). */
export function throttlesByDay(context: ExecutionContext): boolean {
  return Reflect.getMetadata(`THROTTLER:LIMIT${DAY_THROTTLER}`, context.getHandler()) !== undefined;
}

/**
 * The API's throttlers (architecture 11.1): the minute's, for every route, and a day's, only for
 * the routes that set it (a person's page, 6.2). Both are in memory.
 */
export const THROTTLERS: ThrottlerOptions[] = [
  { name: 'default', ttl: 60_000, limit: 100 },
  {
    name: DAY_THROTTLER,
    ttl: 24 * 60 * 60_000,
    // A ceiling no route reaches: each route that uses the window says its own limit.
    limit: 100_000,
    // No extra block: the window slides, and a member is let in again as the oldest hit leaves it.
    blockDuration: 0,
    skipIf: (context) => !throttlesByDay(context),
  },
];
