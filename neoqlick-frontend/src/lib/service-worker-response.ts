import 'server-only';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildId, stampBuildId } from '@/lib/build-id';
import { isShellHost } from '@/lib/hosts';
import { requestHost } from '@/lib/request-host';

/** Read once per file: the source is a file of the build. */
const sources = new Map<string, Promise<string>>();

function read(file: string): Promise<string> {
  let source = sources.get(file);
  if (!source) {
    source = readFile(join(process.cwd(), 'public', file), { encoding: 'utf8' }).catch(
      (error: unknown) => {
        sources.delete(file);
        throw error;
      },
    );
    sources.set(file, source);
  }
  return source;
}

/**
 * An app's service worker (`/<app>-sw.js`) from its source in `public/`, with the build's id in its
 * cache name: each release is a new worker that caches its own shell and deletes the old caches
 * when it takes over, so nobody has to remember to bump a number. The path has a dot, so the proxy
 * (src/proxy.ts) does not touch it. `no-cache`: the browser checks it on every visit and installs
 * it when its bytes changed. An app's worker is for the app's own host: its links are the short
 * addresses, and on the app host, which the three apps share, it would take the whole host. That
 * one has its own (`shell`), which no other host serves.
 */
export async function serviceWorkerResponse(
  file: string,
  host: 'app' | 'shell' = 'app',
): Promise<Response> {
  if (isShellHost(await requestHost()) !== (host === 'shell'))
    return new Response(null, { status: 404 });
  return new Response(stampBuildId(await read(file), buildId()), {
    headers: {
      'Content-Type': 'text/javascript; charset=utf-8',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
