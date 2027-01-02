import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

/*
 * The service workers' push and click handling, run as the browser runs them: the file is
 * evaluated with a `self` of our own, and its listeners are called with made-up events.
 */
const PUBLIC = fileURLToPath(new URL('../../public', import.meta.url));
const WORKERS = [
  ['Cruising', 'cruising-sw-source.js'],
  ['Swipe', 'swipe-sw-source.js'],
  ['Videochat', 'videochat-sw-source.js'],
  ['app host', 'app-sw-source.js'],
] as const;

type Shown = { title: string; options: Record<string, unknown> };

function load(file: string, origin: string) {
  const listeners = new Map<string, (event: unknown) => void>();
  const shown: Shown[] = [];
  const opened: string[] = [];
  const navigated: string[] = [];
  const focused: string[] = [];
  let uncontrolled = false;
  let windows: { url: string }[] = [];
  const self = {
    location: { origin },
    addEventListener: (type: string, listener: (event: unknown) => void) =>
      listeners.set(type, listener),
    registration: {
      showNotification: async (title: string, options: Record<string, unknown>) => {
        shown.push({ title, options });
      },
    },
    clients: {
      matchAll: async () =>
        windows.map((client) => ({
          ...client,
          navigate: async (url: string) => {
            if (uncontrolled) throw new TypeError('not controlled by this worker');
            navigated.push(url);
            return { focus: async () => {} };
          },
          focus: async () => {
            focused.push(client.url);
          },
        })),
      openWindow: async (url: string) => {
        opened.push(url);
      },
      claim: async () => {},
    },
    skipWaiting: async () => {},
  };
  runInNewContext(readFileSync(join(PUBLIC, file), 'utf8'), { self, URL, caches: {} });

  async function push(payload: unknown, raw = false) {
    let waiting: Promise<unknown> = Promise.resolve();
    listeners.get('push')!({
      data: { json: () => (raw ? JSON.parse(payload as string) : payload) },
      waitUntil: (promise: Promise<unknown>) => {
        waiting = promise;
      },
    });
    await waiting;
  }
  async function click(url: unknown, open: { url: string }[] = []) {
    windows = open;
    let waiting: Promise<unknown> = Promise.resolve();
    let closed = false;
    listeners.get('notificationclick')!({
      notification: {
        close: () => {
          closed = true;
        },
        data: url === undefined ? undefined : { url },
      },
      waitUntil: (promise: Promise<unknown>) => {
        waiting = promise;
      },
    });
    await waiting;
    return closed;
  }
  const loseControl = () => {
    uncontrolled = true;
  };
  return { shown, opened, navigated, focused, push, click, loseControl };
}

const ORIGINS = ['https://swipe.neoqlick.com', 'http://swipe.neoqlick.localhost:3000'];

describe.each(WORKERS)('the %s worker', (_name, file) => {
  it('shows exactly the title and the body, and nothing else of the payload', async () => {
    const worker = load(file, ORIGINS[0]!);
    await worker.push({
      title: 'Neoqlick',
      body: 'You have something new.',
      url: '/notifications',
      tag: 'nq-11111111-1111-4111-8111-111111111111',
      app: 'Swipe',
      count: 7,
      name: 'Ana',
      icon: 'https://evil.example/x.png',
      image: 'https://evil.example/y.png',
      actions: [{ action: 'x', title: 'x' }],
      requireInteraction: true,
    });
    expect(worker.shown).toHaveLength(1);
    const { title, options } = worker.shown[0]!;
    expect(title).toBe('Neoqlick');
    expect(Object.keys(options).toSorted()).toEqual(['badge', 'body', 'data', 'icon', 'tag']);
    expect(options.body).toBe('You have something new.');
    // The icons are Neoqlick's own, whatever the payload says.
    expect(options.icon).toBe('/neoqlick/png/favicon-192.png');
    expect(options.badge).toBe('/neoqlick/png/favicon-192.png');
    expect(options.data).toEqual({ url: '/notifications' });
    expect(JSON.stringify(worker.shown)).not.toMatch(/Ana|Swipe|evil/);
  });

  it('keeps a tag only when it is the entry’s own, so a payload cannot name a page there', async () => {
    const worker = load(file, ORIGINS[0]!);
    await worker.push({ title: 'Neoqlick', body: 'b', tag: 'cruising-message' });
    expect(worker.shown[0]!.options).not.toHaveProperty('tag');
  });

  it('says "Neoqlick" and shows no body when the payload brings neither, and survives garbage', async () => {
    const worker = load(file, ORIGINS[0]!);
    await worker.push({});
    await worker.push('not json', true);
    await worker.push(null);
    await worker.push({ title: 7, body: { x: 1 } });
    expect(worker.shown.map((entry) => entry.title)).toEqual(Array(4).fill('Neoqlick'));
    expect(worker.shown.map((entry) => entry.options.body)).toEqual(Array(4).fill(''));
  });

  it.each(ORIGINS)(
    'opens a path on its own origin and keeps its own scheme (%s)',
    async (origin) => {
      const worker = load(file, origin);
      await worker.push({ title: 'Neoqlick', body: 'b', url: '/matches/123?x=1#y' });
      expect((worker.shown[0]!.options.data as { url: string }).url).toBe('/matches/123?x=1#y');
      expect(await worker.click('/matches/123?x=1#y')).toBe(true);
      expect(worker.opened).toEqual([`${origin}/matches/123?x=1#y`]);
    },
  );

  it.each([
    ['a foreign host', 'https://evil.example/phish'],
    ['a protocol-relative path', '//evil.example/phish'],
    ['a path with a backslash', '/\\evil.example/phish'],
    ['a tab hidden in the slashes', '/\t/evil.example/phish'],
    ['a javascript url', 'javascript:alert(1)'],
    ['a data url', 'data:text/html,<script>1</script>'],
    ['a relative path', 'matches/1'],
    ['an empty string', ''],
    ['a number', 7],
    ['an object', { href: '/x' }],
    ['nothing', undefined],
  ])('opens the worker’s own home for %s', async (_name, url) => {
    const worker = load(file, ORIGINS[0]!);
    await worker.push({ title: 'Neoqlick', body: 'b', url });
    expect((worker.shown[0]!.options.data as { url: string }).url).toBe('/');
    // And a notification whose own data was tampered with is checked again on click.
    await worker.click(url);
    expect(worker.opened).toEqual([`${ORIGINS[0]}/`]);
  });

  it('focuses a window of its own and sends it to the page, and never touches another origin’s', async () => {
    const worker = load(file, ORIGINS[0]!);
    await worker.click('/notifications', [
      { url: 'https://cruising.neoqlick.com/en' },
      { url: `${ORIGINS[0]}/en/deck` },
    ]);
    expect(worker.navigated).toEqual([`${ORIGINS[0]}/notifications`]);
    expect(worker.opened).toEqual([]);
  });
});

describe('the app host’s worker, which the three apps share', () => {
  const origin = 'https://app.neoqlick.com';
  const call = `${origin}/es/swipe/matches/3f2b8c1e-9d4a-4b7e-8a61-5c0d2e9f7a10/call`;

  it.each([
    ['the video chat', '/es/videochat/room'],
    ['a Live', '/es/swipe/live/abc'],
    ['going live', '/pt-br/swipe/live/go'],
    ['a call of a match', '/es/swipe/matches/m1/call'],
    ['a call of a conversation', '/es/cruising/messages/c1/call?x=1'],
    ['the Flash composer', '/pt-br/swipe/create'],
    ['the photos of Swipe', '/es/swipe/photos'],
    ['a place being proposed', '/es/cruising/new'],
    ['a place being edited', '/es/cruising/my-spots/s1'],
    ['the photos and videos of Cruising', '/es/cruising/me/media'],
    ['the verification', '/es/videochat/me/verification'],
  ])('leaves a window in %s alone and opens another', async (_name, path) => {
    const worker = load('app-sw-source.js', origin);
    await worker.click('/es/swipe/matches', [{ url: `${origin}${path}` }]);
    expect(worker.navigated).toEqual([]);
    expect(worker.opened).toEqual([`${origin}/es/swipe/matches`]);
    // Another window of the host that is in no call takes it.
    await worker.click('/es/swipe/matches', [
      { url: `${origin}${path}` },
      { url: `${origin}/es/chats` },
    ]);
    expect(worker.navigated).toEqual([`${origin}/es/swipe/matches`]);
  });

  it.each(['/es/swipe/deck', '/es/swipe/matches/m1', '/es/cruising/my-spots', '/es/create'])(
    'uses the window at %s',
    async (path) => {
      const worker = load('app-sw-source.js', origin);
      await worker.click('/es/chats', [{ url: `${origin}${path}` }]);
      expect(worker.navigated).toEqual([`${origin}/es/chats`]);
    },
  );

  it('only shows the window of the call the push is about', async () => {
    const worker = load('app-sw-source.js', origin);
    await worker.click(new URL(call).pathname, [{ url: `${origin}/es/chats` }, { url: call }]);
    expect(worker.focused).toEqual([call]);
    expect([...worker.navigated, ...worker.opened]).toEqual([]);
  });

  it('opens a window when the one there is not its own yet', async () => {
    const worker = load('app-sw-source.js', origin);
    worker.loseControl();
    await worker.click('/es/chats', [{ url: `${origin}/es/swipe/deck` }]);
    expect(worker.opened).toEqual([`${origin}/es/chats`]);
  });
});

describe.each([
  ['Swipe', 'swipe-sw-source.js', 'matches'],
  ['Cruising', 'cruising-sw-source.js', 'messages'],
] as const)('the %s worker and a window that is in a call', (_name, file, folder) => {
  const origin = 'https://swipe.neoqlick.com';
  const call = `${origin}/es/${folder}/3f2b8c1e-9d4a-4b7e-8a61-5c0d2e9f7a10/call`;

  it('never takes the window of a call away: another is used, or a new one opened', async () => {
    const worker = load(file, origin);
    await worker.click('/es/notifications', [{ url: call }]);
    expect(worker.navigated).toEqual([]);
    expect(worker.opened).toEqual([`${origin}/es/notifications`]);
    await worker.click('/es/notifications', [{ url: call }, { url: `${origin}/es/deck` }]);
    expect(worker.navigated).toEqual([`${origin}/es/notifications`]);
  });

  it('only shows the window of the call the push is about', async () => {
    const worker = load(file, origin);
    await worker.click(new URL(call).pathname, [{ url: `${origin}/es/deck` }, { url: call }]);
    expect(worker.focused).toEqual([call]);
    expect([...worker.navigated, ...worker.opened]).toEqual([]);
  });

  it('opens a window when the one there is not its own yet', async () => {
    const worker = load(file, origin);
    worker.loseControl();
    await worker.click('/es/notifications', [{ url: `${origin}/es/deck` }]);
    expect(worker.opened).toEqual([`${origin}/es/notifications`]);
  });
});
