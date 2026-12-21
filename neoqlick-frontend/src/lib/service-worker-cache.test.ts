import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { stampBuildId } from '@/lib/build-id';

/*
 * What the service workers keep and answer, run as the browser runs them: each source is
 * stamped like its route does and evaluated against a fake `self`, `caches` and `fetch`.
 */
const APPS = [
  {
    name: 'Cruising',
    file: 'cruising-sw-source.js',
    origin: 'https://cruising.neoqlick.com',
    offline: '/cruising-offline.html',
    prefix: 'neoqlick-cruising-shell-',
    old: ['neoqlick-cruising-shell-v3', 'cruising-offline-v1', 'neoqlick-cruising-shell-oldbuild'],
    other: ['neoqlick-swipe-shell-v1', 'neoqlick-videochat-shell-v1', 'unrelated'],
  },
  {
    name: 'Swipe',
    file: 'swipe-sw-source.js',
    origin: 'https://swipe.neoqlick.com',
    offline: '/swipe-offline.html',
    prefix: 'neoqlick-swipe-shell-',
    old: ['neoqlick-swipe-offline-v1', 'neoqlick-swipe-shell-oldbuild'],
    other: ['neoqlick-cruising-shell-v3', 'neoqlick-videochat-shell-v1', 'unrelated'],
  },
  {
    name: 'Videochat',
    file: 'videochat-sw-source.js',
    origin: 'https://videochat.neoqlick.com',
    offline: '/videochat-offline.html',
    prefix: 'neoqlick-videochat-shell-',
    old: ['neoqlick-videochat-shell-v1', 'neoqlick-videochat-shell-oldbuild'],
    other: ['neoqlick-swipe-shell-v1', 'neoqlick-cruising-shell-v3', 'unrelated'],
  },
  {
    name: 'app host',
    file: 'app-sw-source.js',
    origin: 'https://app.neoqlick.com',
    offline: '/app-offline.html',
    prefix: 'neoqlick-app-shell-',
    old: ['neoqlick-app-shell-oldbuild'],
    other: ['neoqlick-swipe-shell-v1', 'neoqlick-cruising-shell-v3', 'unrelated'],
  },
] as const;

type Handler = (event: unknown) => void;
type FakeRequest = { method: string; mode: string; url: string };

function load(
  app: (typeof APPS)[number],
  options: { existingCaches?: string[]; putFails?: boolean; languages?: string[] } = {},
) {
  const source = stampBuildId(readFileSync(join(process.cwd(), 'public', app.file), 'utf8'), 'b1');
  const handlers = new Map<string, Handler>();
  /** cache name -> url -> response */
  const store = new Map<string, Map<string, Response>>();
  for (const name of options.existingCaches ?? []) store.set(name, new Map());
  const network = { online: true, calls: [] as string[], next: () => new Response('network') };

  const open = async (name: string) => {
    if (!store.has(name)) store.set(name, new Map());
    const entries = store.get(name)!;
    return {
      addAll: async (urls: string[]) => {
        for (const url of urls) entries.set(app.origin + url, new Response(`shell ${url}`));
      },
      match: async (request: FakeRequest) => entries.get(request.url)?.clone(),
      put: async (request: FakeRequest, response: Response) => {
        if (options.putFails) throw new DOMException('full', 'QuotaExceededError');
        entries.set(request.url, response);
      },
    };
  };
  const caches = {
    open,
    keys: async () => [...store.keys()],
    delete: async (name: string) => store.delete(name),
    match: async (path: string) => {
      for (const entries of store.values()) {
        const hit = entries.get(path) ?? entries.get(app.origin + path);
        if (hit) return hit.clone();
      }
      return undefined;
    },
  };
  const fetch = async (request: FakeRequest) => {
    network.calls.push(request.url);
    if (!network.online) throw new TypeError('offline');
    return network.next();
  };
  const self = {
    addEventListener: (type: string, handler: Handler) => handlers.set(type, handler),
    skipWaiting: async () => undefined,
    clients: { claim: async () => undefined },
    location: { origin: app.origin },
    registration: {},
    navigator: { languages: options.languages ?? [] },
  };
  vm.runInNewContext(source, { self, caches, fetch, URL, Response });

  const lifecycle = async (type: 'install' | 'activate') => {
    let pending: Promise<unknown> = Promise.resolve();
    handlers.get(type)!({ waitUntil: (promise: Promise<unknown>) => (pending = promise) });
    await pending;
  };
  /** `undefined` when the worker does not handle the request (it goes to the network as usual). */
  const request = async (
    path: string,
    init: { method?: string; mode?: string; origin?: string } = {},
  ) => {
    let answer: Promise<Response> | undefined;
    handlers.get('fetch')!({
      waitUntil: (promise: Promise<unknown>) => void kept.push(promise),
      request: {
        method: init.method ?? 'GET',
        mode: init.mode ?? 'no-cors',
        url: (init.origin ?? app.origin) + path,
      },
      respondWith: (promise: Promise<Response>) => (answer = promise),
    });
    return answer;
  };
  /** What the worker told the browser to wait for after answering (`event.waitUntil`). */
  const kept: Promise<unknown>[] = [];
  const stored = () =>
    [...store.entries()].flatMap(([name, entries]) =>
      [...entries.keys()].map((url) => `${name} ${url}`),
    );
  return { lifecycle, request, network, store, stored, handlers, kept };
}

describe.each(APPS)('the $name worker', (app) => {
  const CACHE = `${app.prefix}b1`;

  it('has the build id in its cache name, never the placeholder', () => {
    const raw = readFileSync(join(process.cwd(), 'public', app.file), 'utf8');
    expect(raw).toContain(`'${app.prefix}__BUILD_ID__'`);
    expect(raw).not.toMatch(/shell-v\d/);
    expect(stampBuildId(raw, 'b1')).not.toContain('__BUILD_ID__');
  });

  it('keeps on install only the offline page and the icons, in its own cache', async () => {
    const worker = load(app);
    await worker.lifecycle('install');
    const kept = worker.stored();
    expect(kept.every((entry) => entry.startsWith(`${CACHE} `))).toBe(true);
    expect(kept).toContain(`${CACHE} ${app.origin}${app.offline}`);
    expect(kept.length).toBeGreaterThanOrEqual(3);
    expect(kept.every((entry) => /offline\.html$|\/neoqlick\/(png|svg)\//.test(entry))).toBe(true);
  });

  it('deletes the older caches of its own app by prefix when it takes over, and only those', async () => {
    const worker = load(app, { existingCaches: [...app.old, ...app.other] });
    await worker.lifecycle('install');
    await worker.lifecycle('activate');
    expect([...worker.store.keys()].toSorted()).toEqual([CACHE, ...app.other].toSorted());
  });

  describe('a navigation', () => {
    it('goes to the network first and is never stored', async () => {
      const worker = load(app);
      await worker.lifecycle('install');
      const answer = await worker.request('/en/me', { mode: 'navigate' });
      expect(await (await answer)!.text()).toBe('network');
      expect(worker.network.calls).toEqual([`${app.origin}/en/me`]);
      expect(worker.stored().some((entry) => entry.includes('/en/me'))).toBe(false);
    });

    it('shows the offline page when the network fails', async () => {
      const worker = load(app);
      await worker.lifecycle('install');
      worker.network.online = false;
      const answer = await worker.request('/en/me', { mode: 'navigate' });
      expect(await (await answer)!.text()).toBe(`shell ${app.offline}`);
    });

    it('does not replace a server error with the offline page', async () => {
      const worker = load(app);
      await worker.lifecycle('install');
      worker.network.next = () => new Response('broken', { status: 500 });
      const response = await (await worker.request('/en/me', { mode: 'navigate' }))!;
      expect(response.status).toBe(500);
    });

    it('never answers a page from the cache, even one that sits there', async () => {
      const worker = load(app);
      await worker.lifecycle('install');
      worker.store.get(CACHE)!.set(`${app.origin}/en/me`, new Response('private page'));
      expect(await (await (await worker.request('/en/me', { mode: 'navigate' }))!).text()).toBe(
        'network',
      );
    });
  });

  describe('the build static files', () => {
    const FILE = '/_next/static/chunks/app-1a2b.js';

    it('are fetched once, kept, then answered from the cache', async () => {
      const worker = load(app);
      await worker.lifecycle('install');
      const first = await (await worker.request(FILE))!;
      expect(await first.text()).toBe('network');
      expect(worker.stored()).toContain(`${CACHE} ${app.origin}${FILE}`);
      worker.network.online = false;
      expect(await (await (await worker.request(FILE))!).text()).toBe('network');
      expect(worker.network.calls).toHaveLength(1);
    });

    it('are kept with the deployment query and with a public Cache-Control', async () => {
      const worker = load(app);
      await worker.lifecycle('install');
      worker.network.next = () =>
        new Response('js', { headers: { 'Cache-Control': 'public, max-age=31536000, immutable' } });
      await worker.request(`${FILE}?dpl=abc`);
      expect(worker.stored()).toContain(`${CACHE} ${app.origin}${FILE}?dpl=abc`);
    });

    it.each([
      ['no-store', { 'Cache-Control': 'no-store' }],
      ['no-store among others', { 'Cache-Control': 'max-age=0, No-Store' }],
      ['private', { 'Cache-Control': 'private, max-age=60' }],
      ['private with no other value', { 'Cache-Control': 'PRIVATE' }],
    ])('are never stored when the response says %s', async (_label, headers) => {
      const worker = load(app);
      await worker.lifecycle('install');
      worker.network.next = () => new Response('js', { headers });
      const response = await (await worker.request(FILE))!;
      // Still answered (the page needs it), but nothing is kept.
      expect(await response.text()).toBe('js');
      expect(worker.stored().some((entry) => entry.includes('/_next/'))).toBe(false);
    });

    it('are not kept when they are the end of a redirect', async () => {
      const worker = load(app);
      await worker.lifecycle('install');
      worker.network.next = () => {
        const response = new Response('js');
        Object.defineProperty(response, 'redirected', { value: true });
        return response;
      };
      const response = await (await worker.request(FILE))!;
      expect(await response.text()).toBe('js');
      expect(worker.stored().some((entry) => entry.includes('/_next/'))).toBe(false);
    });

    it('are written inside the event, so the browser waits for the write', async () => {
      const worker = load(app);
      await worker.lifecycle('install');
      await (await worker.request(FILE))!;
      expect(worker.kept).toHaveLength(1);
      await worker.kept[0];
      expect(worker.stored()).toContain(`${CACHE} ${app.origin}${FILE}`);
    });

    it('are still answered when the write fails (a full storage), with nothing left unhandled', async () => {
      const worker = load(app, { putFails: true });
      await worker.lifecycle('install');
      const response = await (await worker.request(FILE))!;
      expect(await response.text()).toBe('network');
      expect(worker.kept).toHaveLength(1);
      await expect(worker.kept[0]).resolves.toBeUndefined();
      expect(worker.stored().some((entry) => entry.includes('/_next/'))).toBe(false);
    });

    it.each([
      ['a 404', 404],
      ['a 500', 500],
      ['a partial 206', 206],
    ])('are never stored when the response is %s', async (_label, status) => {
      const worker = load(app);
      await worker.lifecycle('install');
      worker.network.next = () => new Response('x', { status });
      await worker.request(FILE);
      expect(worker.stored().some((entry) => entry.includes('/_next/'))).toBe(false);
    });
  });

  describe('is not involved at all in', () => {
    const NOT_HANDLED: [string, string, { method?: string; mode?: string; origin?: string }?][] = [
      ['an API route', '/api/swipe/matches'],
      ['a BFF route of a locale', '/en/swipe/api/media'],
      ['a BFF route of Cruising', '/es/cruising/api/media'],
      ['a page fetched by the app (RSC)', '/en/me?_rsc=abc'],
      ['a photo', '/swipe/photos/p1/large'],
      ['a photo through the image optimizer', '/_next/image?url=/swipe/photos/p1'],
      ['an avatar', '/avatar/u1'],
      ['a Flash file', '/swipe/flash-files/f1/video.mp4'],
      ['a video file', '/media/videos/v1.mp4'],
      ['a map tile', '/tiles/12/2048/1024.png'],
      ['a token', '/api/tokens/ws-ticket'],
      ['a ticket in a query', '/en/videochat/call?ticket=abc'],
      ['a token in a static file query', '/_next/static/chunks/a.js?token=abc'],
      ['a token next to the deployment query', '/_next/static/chunks/a.js?dpl=x&access_token=abc'],
      ['notifications', '/api/notifications'],
      ['the notification centre data', '/en/notifications'],
      ['a Server Action post', '/en/swipe/me', { method: 'POST' }],
      ['a post to a static path', '/_next/static/chunks/a.js', { method: 'POST' }],
      ['a delete', '/api/swipe/photos/p1', { method: 'DELETE' }],
      ['a put', '/api/x', { method: 'PUT' }],
      ['another origin', '/_next/static/chunks/a.js', { origin: 'https://evil.example' }],
      [
        'the icons of another origin',
        '/neoqlick/png/favicon-192.png',
        { origin: 'https://evil.example' },
      ],
    ];

    it.each(NOT_HANDLED)('%s', async (_label, path, init) => {
      const worker = load(app);
      await worker.lifecycle('install');
      // Even with something of the same name in the cache, the worker does not answer.
      worker.store.get(CACHE)!.set(`${app.origin}${path}`, new Response('stale'));
      const before = worker.stored().length;
      expect(await worker.request(path, init)).toBeUndefined();
      expect(worker.network.calls).toEqual([]);
      expect(worker.stored()).toHaveLength(before);
    });
  });

  it('serves the icons from its shell cache', async () => {
    const worker = load(app);
    await worker.lifecycle('install');
    worker.network.online = false;
    const response = await (await worker.request('/neoqlick/png/favicon-192.png'))!;
    expect(await response.text()).toBe('shell /neoqlick/png/favicon-192.png');
  });

  it('has no handler for anything but install, activate, fetch, push and notificationclick', () => {
    const worker = load(app);
    expect([...worker.handlers.keys()].toSorted()).toEqual([
      'activate',
      'fetch',
      'install',
      'notificationclick',
      'push',
    ]);
  });
});

describe('the app host’s offline page', () => {
  const app = APPS.find(({ name }) => name === 'app host')!;
  const page = readFileSync(join(process.cwd(), 'public', 'app-offline.html'), 'utf8');

  async function langOf(path: string, languages: string[] = []) {
    const worker = load(app, { languages });
    await worker.lifecycle('install');
    worker.store.get(`${app.prefix}b1`)!.set(app.origin + app.offline, new Response(page));
    worker.network.online = false;
    const html = await (await worker.request(path, { mode: 'navigate' }))!.text();
    return /<html lang="([^"]+)">/.exec(html)?.[1];
  }

  it.each([
    ['/es/swipe/deck', 'es'],
    ['/pt/chats', 'pt-PT'],
    ['/pt-br/cruising/map?x=1', 'pt-BR'],
    ['/fr', 'fr'],
  ])('speaks the language of the address: %s is %s', async (path, lang) => {
    expect(await langOf(path, ['de-DE'])).toBe(lang);
  });

  it.each([
    [['de-AT', 'en'], 'de'],
    [['pt-BR'], 'pt-BR'],
    [['pt-AO'], 'pt-PT'],
    [['ja', 'it-IT'], 'it'],
    [['ja'], 'en'],
    [[], 'en'],
  ])(
    'at the root, where the installed app opens, speaks the browser’s: %j is %s',
    async (languages, lang) => {
      expect(await langOf('/', languages)).toBe(lang);
    },
  );
});
