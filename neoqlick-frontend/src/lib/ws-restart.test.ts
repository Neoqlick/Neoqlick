import { describe, expect, it } from 'vitest';
import { isRecoverableLiveClose } from './swipe-live';
import { keepsCallOnClose } from './videochat-resume';
import {
  createRestartBackoff,
  isServiceRestart,
  RESTART_BUDGET_MS,
  restartDelayMs,
} from './ws-restart';

describe('restartDelayMs', () => {
  it('the first retry is uniform between 3 and 8 seconds', () => {
    expect(restartDelayMs(0, () => 0)).toBe(3_000);
    expect(restartDelayMs(0, () => 0.5)).toBe(5_500);
    expect(restartDelayMs(0, () => 0.9999)).toBeLessThanOrEqual(8_000);
  });

  it('then 2, 4, 8, 16 and 30 seconds caps, fully jittered, the last one repeating', () => {
    const caps = [2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000];
    caps.forEach((cap, index) => {
      expect(restartDelayMs(index + 1, () => 1)).toBe(cap);
      expect(restartDelayMs(index + 1, () => 0.5)).toBe(cap / 2);
    });
  });

  it('never rounds down to a busy loop', () => {
    expect(restartDelayMs(1, () => 0)).toBe(500);
    expect(restartDelayMs(5, () => 0.0001)).toBe(500);
  });
});

describe('createRestartBackoff', () => {
  it('is idle until a 1012 begins an episode', () => {
    const backoff = createRestartBackoff(() => 0);
    expect(backoff.active).toBe(false);
    expect(backoff.next()).toBeNull();
    backoff.begin();
    expect(backoff.active).toBe(true);
  });

  it('walks the schedule and ends after 3 minutes', () => {
    let now = 1_000;
    const backoff = createRestartBackoff(
      () => now,
      () => 1,
    );
    backoff.begin();
    expect(backoff.next()).toBe(8_000);
    expect(backoff.next()).toBe(2_000);
    expect(backoff.next()).toBe(4_000);
    // A second 1012 inside the episode goes on with it.
    backoff.begin();
    expect(backoff.next()).toBe(8_000);
    now += RESTART_BUDGET_MS - 1;
    expect(backoff.next()).not.toBeNull();
    now += 1;
    expect(backoff.next()).toBeNull();
    expect(backoff.active).toBe(false);
  });

  it('a connection that came back resets it, and the next episode starts at the first wait', () => {
    const backoff = createRestartBackoff(
      () => 0,
      () => 0,
    );
    backoff.begin();
    backoff.next();
    backoff.next();
    backoff.reset();
    expect(backoff.active).toBe(false);
    backoff.begin();
    expect(backoff.next()).toBe(3_000);
  });
});

describe('close codes', () => {
  it('1012 is the restart', () => {
    expect(isServiceRestart(1012)).toBe(true);
    expect(isServiceRestart(1006)).toBe(false);
    expect(isServiceRestart(undefined)).toBe(false);
  });

  it('a Live close of 1012 is recoverable, like any lost connection', () => {
    expect(isRecoverableLiveClose(1012)).toBe(true);
    expect(isRecoverableLiveClose(1000)).toBe(false);
  });

  it('a call is kept through a lost socket or a restart, and ended by a close the server meant', () => {
    for (const code of [1006, 1001, 1012, 1011, undefined])
      expect(keepsCallOnClose(code)).toBe(true);
    for (const code of [4401, 4403, 4409, 4429]) expect(keepsCallOnClose(code)).toBe(false);
  });
});
