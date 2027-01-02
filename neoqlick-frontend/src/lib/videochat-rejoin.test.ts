import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRun, HEALTHY_MS, REJOIN_WAITS_MS, TOKEN_ANSWER_MS } from './videochat-rejoin';

const TOKEN = { url: 'wss://rtc.test', token: 't' };

function make(open = true) {
  const ask = vi.fn(() => open);
  const join = vi.fn();
  const giveUp = vi.fn();
  return { ask, join, giveUp, run: createRun({ ask, join, giveUp }) };
}
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a room that is lost is joined again with a new token', () => {
  it('asks at once the first time, and joins with the answer, once', () => {
    const { run, ask, join } = make();
    run.lost();
    vi.advanceTimersByTime(REJOIN_WAITS_MS[0]);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(run.wants).toBe(true);
    expect(run.token(TOKEN)).toBe(true);
    expect(join).toHaveBeenCalledWith(TOKEN);
    // The same answer twice, or an answer nobody asked for: nothing.
    expect(run.token(TOKEN)).toBe(false);
    expect(join).toHaveBeenCalledTimes(1);
  });

  it('never uses an answer it did not ask for', () => {
    const { run, join } = make();
    expect(run.token(TOKEN)).toBe(false);
    expect(join).not.toHaveBeenCalled();
  });

  it('waits longer each time it loses the room again, and gives up after the last wait', async () => {
    const { run, ask, giveUp } = make();
    for (const [index, pause] of REJOIN_WAITS_MS.entries()) {
      run.lost();
      await wait(pause);
      expect(ask).toHaveBeenCalledTimes(index + 1);
      expect(run.token(TOKEN)).toBe(true);
    }
    run.lost();
    expect(giveUp).toHaveBeenCalledTimes(1);
    expect(run.wants).toBe(false);
  });

  it('a room that stays joined starts the waits over', async () => {
    const { run, ask, giveUp } = make();
    for (let round = 0; round < 10; round += 1) {
      run.lost();
      await wait(REJOIN_WAITS_MS[0]);
      run.token(TOKEN);
      run.connected();
      await wait(HEALTHY_MS);
    }
    expect(ask).toHaveBeenCalledTimes(10);
    expect(giveUp).not.toHaveBeenCalled();
  });

  it('a room that is up for an instant and lost again does not start the waits over', async () => {
    const { run, ask, giveUp } = make();
    // A publication that keeps failing: up, then lost at once, again and again.
    for (let round = 0; round < 12 && giveUp.mock.calls.length === 0; round += 1) {
      run.lost();
      await wait(REJOIN_WAITS_MS.at(-1)!);
      run.token(TOKEN);
      run.connected();
      await wait(1_000);
    }
    expect(giveUp).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls.length).toBeLessThanOrEqual(REJOIN_WAITS_MS.length);
  });

  it('a second `connected` while the time runs does not restart it', async () => {
    const { run, ask } = make();
    run.lost();
    await wait(0);
    run.token(TOKEN);
    run.connected();
    await wait(6_000);
    run.connected();
    await wait(HEALTHY_MS - 6_000 + 500);
    // Healthy since the first: the next loss is tried at once, not after the second wait.
    run.lost();
    await wait(0);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('a room lost before it is healthy cancels the count', async () => {
    const { run } = make();
    run.lost();
    await wait(0);
    run.token(TOKEN);
    run.connected();
    run.stop();
    await wait(HEALTHY_MS * 2);
    expect(run.alive).toBe(false);
  });

  it('asks again when no answer comes, and a busy server is tried at the next wait', async () => {
    const { run, ask } = make();
    run.lost();
    await wait(0);
    await wait(TOKEN_ANSWER_MS + REJOIN_WAITS_MS[1]);
    expect(ask).toHaveBeenCalledTimes(2);
    run.unavailable();
    await wait(REJOIN_WAITS_MS[2]);
    expect(ask).toHaveBeenCalledTimes(3);
  });

  it('a token that could not be asked for (the socket is down) is asked for when it is back, once', async () => {
    const { run, ask } = make(false);
    run.lost();
    await wait(0);
    expect(ask).toHaveBeenCalledTimes(1);
    // The answer is not waited for while nothing was sent: no retry timer runs.
    await wait(60_000);
    expect(ask).toHaveBeenCalledTimes(1);
    ask.mockReturnValue(true);
    run.socketBack();
    expect(ask).toHaveBeenCalledTimes(2);
    run.socketBack();
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('denied gives up at once', () => {
    const { run, giveUp, join } = make();
    run.lost();
    vi.advanceTimersByTime(0);
    run.denied();
    expect(giveUp).toHaveBeenCalledTimes(1);
    expect(run.token(TOKEN)).toBe(false);
    expect(join).not.toHaveBeenCalled();
  });

  it('a stopped run asks nothing, joins nothing and gives nothing up', async () => {
    const { run, ask, join, giveUp } = make();
    run.lost();
    run.stop();
    await wait(120_000);
    expect(ask).not.toHaveBeenCalled();
    expect(run.alive).toBe(false);
    run.lost();
    run.unavailable();
    run.denied();
    run.socketBack();
    expect(run.token(TOKEN)).toBe(false);
    expect(join).not.toHaveBeenCalled();
    expect(giveUp).not.toHaveBeenCalled();
  });

  it('stopped while a token is waited for: the answer that comes later is nobody’s', async () => {
    const { run, join } = make();
    run.lost();
    await wait(0);
    run.stop();
    expect(run.token(TOKEN)).toBe(false);
    expect(join).not.toHaveBeenCalled();
  });
});
