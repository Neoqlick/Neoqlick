/*
 * Service worker of cruising.neoqlick.com. This is the SOURCE: `/cruising-sw.js` is served by
 * `src/app/cruising-sw.js/route.ts`, which puts the build's id where `__BUILD_ID__` is, so every
 * build is a new worker with its own cache and the old ones are deleted when it takes over. The
 * three apps' workers have one shape (they differ only in the names and the shell's list below).
 * - Shows a push's title and body and nothing else (the text never names the app, a person or the
 *   content) and opens the page its url names on this origin, or the app's home.
 * - Keeps the offline page, the icons and the build's static files (`/_next/static/`, named by
 *   their content) and nothing else: a response is stored only if it is a same-origin `GET`
 *   answered 200 (not the end of a redirect) and not marked `no-store` or `private`. Pages, the API, the BFF routes, photos,
 *   Flash and video files, tiles, tokens, notifications and every non-GET are never cached nor
 *   answered from the cache: the worker does not even look at them. A page is network-first and
 *   shows the offline page only when the network fails.
 */
const CACHE = 'neoqlick-cruising-shell-__BUILD_ID__';
const OLD_CACHE_PREFIXES = ['cruising-', 'neoqlick-cruising-'];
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
            .filter(
              (name) => name !== CACHE && OLD_CACHE_PREFIXES.some((prefix) => name.startsWith(prefix)),
            )
            .map((name) => caches.delete(name)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

/**
 * The only requests the cache ever answers: the shell's own files and the build's static files,
 * without a query (or with only the deployment's `dpl`, which carries nothing personal).
 */
function isShellAsset(url) {
  const plainQuery = [...url.searchParams.keys()].every((key) => key === 'dpl');
  return plainQuery && (url.pathname.startsWith('/_next/static/') || SHELL.includes(url.pathname));
}

/**
 * Whether a response may be kept: a complete 200, not the end of a redirect (that may be another
 * person's page or a sign-in), that does not say `no-store` or `private`.
 */
function isStorable(response) {
  if (response.status !== 200 || response.type === 'opaque' || response.redirected) return false;
  const control = (response.headers.get('Cache-Control') || '').toLowerCase();
  return !/(^|[\s,])(no-store|private)(?=[\s,=]|$)/.test(control);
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

  // The app shell: from the cache, fetched (and kept if it may be) the first time. Everything
  // else is not handled here: it goes to the network as if there were no worker.
  if (isShellAsset(url)) {
    event.respondWith(
      caches.open(CACHE).then((cache) =>
        cache.match(request).then(
          (hit) =>
            hit ??
            fetch(request).then((response) => {
              // A write that fails (full storage) must not fail the answer nor outlive the event.
              if (isStorable(response)) {
                event.waitUntil(cache.put(request, response.clone()).catch(() => {}));
              }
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

/** The call page of this app: a window there has its camera and microphone on. */
const KEPT = /^\/[a-z-]+\/messages\/[^/]+\/call\/?$/;

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  // Checked again here: the notification's own data is not trusted either.
  const url = new URL(
    pathOf(event.notification.data && event.notification.data.url),
    self.location.origin,
  ).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const own = windows.filter((client) => client.url.startsWith(self.location.origin));
      const kept = (client) => KEPT.test(new URL(client.url).pathname);
      // The very page the push is about, already open (a call): only shown.
      const same = own.find((client) => client.url === url && kept(client));
      if (same) return same.focus();
      // A window in a call is never taken away (its camera and microphone are on): another is used.
      const open = own.find((client) => !kept(client));
      if (!open) return self.clients.openWindow(url);
      // A window this worker does not control yet cannot be sent anywhere.
      return open.navigate(url).then(
        (client) => (client ?? open).focus(),
        () => self.clients.openWindow(url),
      );
    }),
  );
});
