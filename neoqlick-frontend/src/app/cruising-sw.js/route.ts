import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildId, stampBuildId } from '@/lib/build-id';

/** Read once: the source is a file of the build. */
let source: Promise<string> | undefined;
const read = () =>
  (source ??= readFile(join(process.cwd(), 'public', 'cruising-sw-source.js'), {
    encoding: 'utf8',
  }).catch((error: unknown) => {
    source = undefined;
    throw error;
  }));

/**
 * Cruising's service worker (`/cruising-sw.js`), with the build's id in its cache name: each
 * release is a new worker that caches its own shell and deletes the old caches when it takes over,
 * so nobody has to remember to bump a number. The path has a dot, so the proxy (src/proxy.ts)
 * does not touch it. `no-cache`: the browser checks it on every visit and installs it when its
 * bytes changed.
 */
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  return new Response(stampBuildId(await read(), buildId()), {
    headers: {
      'Content-Type': 'text/javascript; charset=utf-8',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
