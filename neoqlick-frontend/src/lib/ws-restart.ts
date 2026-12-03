/**
 * How a WebSocket client comes back after the API restarted (a deploy). The server closes every
 * socket with 1012 "Service restart" and is down for a few seconds, so everybody must not knock at
 * once: the first retry waits 3 to 8 seconds, then 2, 4, 8, 16 and 30 seconds, each with full
 * jitter, for 3 minutes. Attempts made in this time are not counted against a component's own
 * limit of lost connections.
 */

/** The close code the API sends when it shuts down for a deploy. */
export const SERVICE_RESTART_CLOSE = 1012;
/** How long a client keeps trying after the first 1012. */
export const RESTART_BUDGET_MS = 3 * 60_000;
/** The first retry: uniform between these. */
const FIRST_MIN_MS = 3_000;
const FIRST_MAX_MS = 8_000;
/** The caps of the next retries (the last one repeats); each wait is uniform up to its cap. */
const CAPS_MS = [2_000, 4_000, 8_000, 16_000, 30_000];
/** Never less than this: a jittered wait that rounds to nothing would be a busy loop. */
const FLOOR_MS = 500;

/** The wait before retry number `attempt` (0 is the first). */
export function restartDelayMs(attempt: number, random: () => number = Math.random): number {
  if (attempt <= 0) return Math.round(FIRST_MIN_MS + random() * (FIRST_MAX_MS - FIRST_MIN_MS));
  const cap = CAPS_MS[Math.min(attempt - 1, CAPS_MS.length - 1)] as number;
  return Math.max(FLOOR_MS, Math.round(random() * cap));
}

/** Whether a close is the API restarting. */
export function isServiceRestart(code: number | undefined): boolean {
  return code === SERVICE_RESTART_CLOSE;
}

export interface RestartBackoff {
  /** An episode is on: a 1012 was heard and nothing has connected since. */
  readonly active: boolean;
  /** A 1012 arrived: starts the episode, or goes on with the one that is running. */
  begin(): void;
  /** The wait before the next try, or null when the 3 minutes are over (the episode ends). */
  next(): number | null;
  /** Connected again (or the person left): the episode is over. */
  reset(): void;
}

export function createRestartBackoff(
  now: () => number = Date.now,
  random: () => number = Math.random,
): RestartBackoff {
  let startedAt: number | null = null;
  let attempt = 0;
  return {
    get active() {
      return startedAt !== null;
    },
    begin() {
      if (startedAt !== null) return;
      startedAt = now();
      attempt = 0;
    },
    next() {
      if (startedAt === null) return null;
      if (now() - startedAt >= RESTART_BUDGET_MS) {
        startedAt = null;
        return null;
      }
      const delay = restartDelayMs(attempt, random);
      attempt += 1;
      return delay;
    },
    reset() {
      startedAt = null;
      attempt = 0;
    },
  };
}
