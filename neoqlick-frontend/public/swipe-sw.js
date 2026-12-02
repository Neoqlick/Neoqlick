/*
 * Service worker of swipe.neoqlick.com:
 * - Shows Swipe's discreet notifications (new match, new message, «me encanta») and opens Swipe when tapped.
 * - Caches only the static offline fallback page and app icons; pages, API responses, private photos and
 *   Flash files are NEVER cached and always go straight to the network.
 */
const CACHE = 'neoqlick-swipe-offline-v1';
const OFFLINE_URL = '/swipe-offline.html';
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
            .filter((name) => name.startsWith('neoqlick-swipe-') && name !== CACHE)
            .map((name) => caches.delete(name)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Navigation requests always go to the network; on failure, serve the static offline page.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(() =>
        caches.match(OFFLINE_URL).then((offline) => offline ?? Response.error()),
      ),
    );
    return;
  }

  // Only the static offline icons are served from cache; never intercept photos, Flashes or API routes.
  if (SHELL.includes(url.pathname)) {
    event.respondWith(
      caches.match(request).then((hit) => hit ?? fetch(request)),
    );
  }
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const title = typeof data.title === 'string' ? data.title : 'Swipe';
  const url = typeof data.url === 'string' && data.url.startsWith('/') ? data.url : '/';
  event.waitUntil(
    self.registration.showNotification(title, {
      body: typeof data.body === 'string' ? data.body : '',
      icon: '/neoqlick/png/favicon-192.png',
      badge: '/neoqlick/png/favicon-192.png',
      tag: typeof data.tag === 'string' ? data.tag : 'swipe',
      data: { url },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url ?? '/', self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const open = windows.find((client) => client.url.startsWith(self.location.origin));
      if (open) return open.navigate(url).then((client) => (client ?? open).focus());
      return self.clients.openWindow(url);
    }),
  );
});
