import 'server-only';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Safe in a cache name and a file: what `next build` writes is letters and digits. */
const VALID = /^[A-Za-z0-9_-]{1,64}$/;

let cached: string | undefined;

/**
 * The id of this build (`.next/BUILD_ID`, written by `next build` and kept in the standalone
 * output). `dev` where there is none (`next dev`), so a development worker has a stable name.
 */
export function buildId(): string {
  if (cached === undefined) {
    try {
      const id = readFileSync(join(process.cwd(), '.next', 'BUILD_ID'), {
        encoding: 'utf8',
      }).trim();
      cached = VALID.test(id) ? id : 'dev';
    } catch {
      cached = 'dev';
    }
  }
  return cached;
}

/** Puts a build's id where a service worker's source has `__BUILD_ID__`. */
export function stampBuildId(source: string, id: string): string {
  return source.replaceAll('__BUILD_ID__', id);
}
