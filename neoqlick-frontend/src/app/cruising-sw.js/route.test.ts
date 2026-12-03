import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const build = vi.hoisted(() => ({ id: 'abc123XYZ' }));
vi.mock('@/lib/build-id', async (original) => ({
  ...(await original<object>()),
  buildId: () => build.id,
}));

import { GET } from './route';

const SOURCE = readFileSync(join(process.cwd(), 'public', 'cruising-sw-source.js'), 'utf8');

type Handler = (event: unknown) => void;

/** Runs the worker's code against a fake worker scope; returns what it did. */
function run(code: string, options: { existingCaches?: string[]; online?: boolean } = {}) {
  const handlers = new Map<string, Handler>();
  const cacheNames = new Set(options.existingCaches ?? []);
  const opened: string[] = [];
  const added: string[][] = [];
  const stored = new Map<string, Response>([['/cruising-offline.html', new Response('offline')]]);
  const scope = {
    addEventListener: (type: string, handler: Handler) => handlers.set(type, handler),
    skipWaiting: async () => undefined,
    clients: { claim: async () => undefined },
    location: {
      origin: 'https://cruising.neoqlick.com',
      href: 'https://cruising.neoqlick.com/cruising-sw.js',
    },
    registration: {},
  };
  const caches = {
    open: async (name: string) => {
      opened.push(name);
      cacheNames.add(name);
      return {
        addAll: async (urls: string[]) => void added.push(urls),
        match: async () => undefined,
        put: async () => undefined,
      };
    },
    keys: async () => [...cacheNames],
    delete: async (name: string) => cacheNames.delete(name),
    match: async (url: string) => stored.get(url),
  };
  const fetch = async () => {
    if (options.online === false) throw new TypeError('offline');
    return new Response('page');
  };
  vm.runInNewContext(code, { self: scope, caches, fetch, URL, Response });
  const waitUntil = async (type: string) => {
    let pending: Promise<unknown> = Promise.resolve();
    handlers.get(type)!({ waitUntil: (promise: Promise<unknown>) => (pending = promise) });
    await pending;
  };
  const navigate = async () => {
    let answer: Promise<Response> | undefined;
    handlers.get('fetch')!({
      request: { method: 'GET', mode: 'navigate', url: 'https://cruising.neoqlick.com/en/map' },
      respondWith: (promise: Promise<Response>) => (answer = promise),
    });
    return answer!;
  };
  return { waitUntil, navigate, opened, added, cacheNames };
}

describe('/cruising-sw.js', () => {
  it('has no hand-bumped cache name in its source, only the build placeholder', () => {
    expect(SOURCE).toContain("'neoqlick-cruising-shell-__BUILD_ID__'");
    expect(SOURCE).not.toMatch(/shell-v\d/);
  });

  it('is the worker with this build id in its cache name, never the placeholder', async () => {
    const response = await GET();
    const code = await response.text();
    expect(response.headers.get('content-type')).toContain('text/javascript');
    expect(response.headers.get('cache-control')).toBe('no-cache');
    expect(code).toContain("'neoqlick-cruising-shell-abc123XYZ'");
    expect(code).not.toContain('__BUILD_ID__');
  });

  it('is a different worker, with another cache, on the next build', async () => {
    const first = await (await GET()).text();
    build.id = 'next-build-2';
    const second = await (await GET()).text();
    expect(second).not.toBe(first);
    expect(second).toContain("'neoqlick-cruising-shell-next-build-2'");
    build.id = 'abc123XYZ';
  });

  it('caches its shell under the build name and deletes the older caches when it takes over', async () => {
    const worker = run(await (await GET()).text(), {
      existingCaches: [
        'neoqlick-cruising-shell-v3',
        'neoqlick-cruising-shell-oldbuild',
        'neoqlick-swipe-shell-v1',
      ],
    });
    await worker.waitUntil('install');
    expect(worker.opened).toEqual(['neoqlick-cruising-shell-abc123XYZ']);
    expect(worker.added[0]).toContain('/cruising-offline.html');
    await worker.waitUntil('activate');
    expect([...worker.cacheNames].toSorted()).toEqual([
      'neoqlick-cruising-shell-abc123XYZ',
      'neoqlick-swipe-shell-v1',
    ]);
  });

  it('still shows the offline page when a page cannot be fetched', async () => {
    const worker = run(await (await GET()).text(), { online: false });
    const response = await worker.navigate();
    expect(await response.text()).toBe('offline');
  });
});
