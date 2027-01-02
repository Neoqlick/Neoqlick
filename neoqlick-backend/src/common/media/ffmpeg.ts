import { spawn } from 'node:child_process';
import { parseProbe, type ProbeResult } from './video-probe.js';

/** How long ffprobe may run before it is killed. */
export const PROBE_TIMEOUT_MS = 30_000;
/** The most a tool may print on stdout (a poster frame as PNG, ffprobe's JSON). */
const MAX_STDOUT_BYTES = 40 * 1024 * 1024;

export interface RunResult {
  code: number | null;
  stdout: Buffer;
  stderr: string;
}

/**
 * Runs a program with arguments (never through a shell, so nothing in a path can become a
 * command), killing it after `timeoutMs`. `lowPriority` starts it under `nice`, so a transcode
 * never slows the API or the website down. Aborting `signal` kills it too (a job taken out of the
 * queue while it runs).
 */
export function run(
  program: string,
  args: string[],
  timeoutMs: number,
  lowPriority = false,
  signal?: AbortSignal,
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const [command, commandArgs] = lowPriority
      ? ['nice', ['-n', '19', program, ...args]]
      : [program, args];
    const child = spawn(command, commandArgs, { stdio: ['ignore', 'pipe', 'pipe'], shell: false });
    const out: Buffer[] = [];
    let outBytes = 0;
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    const stop = () => child.kill('SIGKILL');
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
    child.stdout.on('data', (chunk: Buffer) => {
      outBytes += chunk.length;
      if (outBytes > MAX_STDOUT_BYTES) child.kill('SIGKILL');
      else out.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      // The end of the log is what explains a failure.
      err = (err + chunk.toString()).slice(-4000);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      resolve({ code, stdout: Buffer.concat(out), stderr: err });
    });
  });
}

/** The video's duration and size, or null when it isn't a video ffprobe can read. */
export async function probeVideo(path: string): Promise<ProbeResult | null> {
  try {
    const result = await run(
      'ffprobe',
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path],
      PROBE_TIMEOUT_MS,
    );
    return result.code === 0 ? parseProbe(result.stdout.toString()) : null;
  } catch {
    return null;
  }
}
