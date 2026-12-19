import { describe, expect, it, vi } from 'vitest';
import { unwind, type LeaveEnv } from './history';

function env() {
  let popstate: (() => void) | undefined;
  let timer: (() => void) | undefined;
  const calls = { go: [] as number[], removed: 0, cleared: 0 };
  const value: LeaveEnv = {
    history: { go: (delta) => calls.go.push(delta) },
    addPopstate: (listener) => {
      popstate = listener;
      return () => {
        calls.removed += 1;
      };
    },
    setTimer: (callback) => {
      timer = callback;
      return () => {
        calls.cleared += 1;
      };
    },
  };
  return { value, calls, pop: () => popstate?.(), time: () => timer?.() };
}

describe('undoing the composer’s history entries', () => {
  it('goes on at once, touching no history, when the composer pushed nothing', () => {
    const { value, calls } = env();
    const then = vi.fn();
    unwind(0, value, then);
    expect(then).toHaveBeenCalledTimes(1);
    expect(calls.go).toEqual([]);
  });

  it('goes back by the depth in one step and goes on when the browser has done it', () => {
    const { value, calls, pop } = env();
    const then = vi.fn();
    unwind(2, value, then);
    expect(calls.go).toEqual([-2]);
    expect(then).not.toHaveBeenCalled();
    pop();
    expect(then).toHaveBeenCalledTimes(1);
    expect(calls.removed).toBe(1);
    expect(calls.cleared).toBe(1);
  });

  it('goes on after a second when the browser ignores go(), and only once', () => {
    const { value, calls, pop, time } = env();
    const then = vi.fn();
    unwind(1, value, then);
    time();
    expect(then).toHaveBeenCalledTimes(1);
    pop();
    time();
    expect(then).toHaveBeenCalledTimes(1);
    expect(calls.removed).toBe(1);
  });

  it('waits one second for it', () => {
    const delays: number[] = [];
    const { value } = env();
    unwind(
      1,
      { ...value, setTimer: (callback, ms) => (delays.push(ms), value.setTimer(callback, ms)) },
      () => {},
    );
    expect(delays).toEqual([1000]);
  });
});
