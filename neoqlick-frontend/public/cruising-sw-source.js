/*
 * Service worker of cruising.neoqlick.com. This is the SOURCE: `/cruising-sw.js` is served by
 * `src/app/cruising-sw.js/route.ts`, which puts the build's id where `__BUILD_ID__` is, so every
 * build is a new worker with its own cache and the old one is deleted when it takes over.
 * - Shows a push's title and body and nothing else (the text never names the app, a person or the
 *   content) and opens the page its url names on this origin, or Cruising's home.
 * - Keeps an offline page ("You're offline") and the app shell (the icons and the
 *   build's static files, which never change under the same name), so the installed app opens
 *   something useful without a connection. Pages, the API, the BFF routes and members' photos are
 *   never cached: they are personal or change all the time.
 */
const CACHE = 'neoqlick-cruising-shell-__BUILD_ID__';
const OFFLINE_URL = '/cruising-offline.html';
const SHELL = [
  OFFLINE_URL,
  '/neoqlick/png/favicon-192.png',
  '/neoqlick/png/favicon-512.png',
  '/neoqlick/svg/favicon.svg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => (name.startsWith('cruising-') || name.startsWith('neoqlick-cruising-')) && name !== CACHE)
            .map((name) => caches.delete(name)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

/** The build's files (`/_next/static/…`, named by their content) and the shell's own. */
function isShellAsset(url) {
  return url.pathname.startsWith('/_next/static/') || SHELL.includes(url.pathname);
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // A page: always from the network; without one, the offline page.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(() =>
        caches.match(OFFLINE_URL).then((offline) => offline ?? Response.error()),
      ),
    );
    return;
  }

  // The app shell: from the cache, fetched (and kept) the first time.
  if (isShellAsset(url)) {
    event.respondWith(
      caches.open(CACHE).then((cache) =>
        cache.match(request).then(
          (hit) =>
            hit ??
            fetch(request).then((response) => {
              if (response.ok) cache.put(request, response.clone());
              return response;
            }),
        ),
      ),
    );
  }
});

/** The generic text of every push. Nothing else of the payload is shown. */
const DEFAULT_TITLE = 'Neoqlick';

/**
 * The page a push opens, as a path on this worker's own origin: its own scheme and host (https in
 * production, http on `*.localhost` in development) are the worker's, never the payload's. A
 * foreign host, a `//` or backslash path, anything that is not a path and anything that resolves
 * elsewhere is the worker's own home page.
 */
function pathOf(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return '/';
  try {
    const url = new URL(value, self.location.origin);
    return url.origin === self.location.origin ? url.pathname + url.search + url.hash : '/';
  } catch {
    return '/';
  }
}

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  if (data === null || typeof data !== 'object') data = {};
  // Only the title and the body are shown (the tag only replaces an earlier one of the same entry).
  const title = typeof data.title === 'string' && data.title ? data.title : DEFAULT_TITLE;
  const options = {
    body: typeof data.body === 'string' ? data.body : '',
    icon: '/neoqlick/png/favicon-192.png',
    badge: '/neoqlick/png/favicon-192.png',
    data: { url: pathOf(data.url) },
  };
  if (typeof data.tag === 'string' && /^nq-[0-9a-f-]{36}$/i.test(data.tag)) options.tag = data.tag;
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  // Checked again here: the notification's own data is not trusted either.
  const url = new URL(
    pathOf(event.notification.data && event.notification.data.url),
    self.location.origin,
  ).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const open = windows.find((client) => client.url.startsWith(self.location.origin));
      if (open) return open.navigate(url).then((client) => (client ?? open).focus());
      return self.clients.openWindow(url);
    }),
  );
});
