import { describe, expect, it } from 'vitest';
import { run } from './ffmpeg.js';

/** A program that waits, so only a kill ends it early: node itself, which every machine running the tests has. */
const WAIT = ['-e', 'setTimeout(() => {}, 30000)'];

describe('run', () => {
  it('returns what the program printed and its exit code', async () => {
    const result = await run(
      process.execPath,
      ['-e', 'process.stdout.write("out"); process.stderr.write("err"); process.exit(3)'],
      10_000,
    );
    expect(result.code).toBe(3);
    expect(result.stdout.toString()).toBe('out');
    expect(result.stderr).toBe('err');
  });

  it('kills the program when its time runs out', async () => {
    const result = await run(process.execPath, WAIT, 200);
    expect(result.code).toBeNull();
  });

  it('kills the program when its signal is aborted', async () => {
    const controller = new AbortController();
    const running = run(process.execPath, WAIT, 20_000, false, controller.signal);
    setTimeout(() => controller.abort(), 100);
    expect((await running).code).toBeNull();
  });

  it('does not even keep a program whose signal was aborted before it started', async () => {
    const result = await run(process.execPath, WAIT, 20_000, false, AbortSignal.abort());
    expect(result.code).toBeNull();
  });
});
