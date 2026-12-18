import { BELL_POLL_MS } from '@/lib/notifications';
import { realtimeBusy } from './busy';

/** A request gets this long to answer. */
const ASK_TIMEOUT_MS = 15_000;

type Listener = (body: unknown) => void;

type Feed = { listeners: Set<Listener>; timer: ReturnType<typeof setInterval>; asking: boolean };

/** One feed per route handler: what the bell and the app switcher of a page share. */
const feeds = new Map<string, Feed>();

/** Asks the route handler once, unless one answer is already on its way, and hands the body on. */
export function refreshCounts(endpoint: string): void {
  const feed = feeds.get(endpoint);
  if (!feed || feed.asking) return;
  if (document.visibilityState !== 'visible' || realtimeBusy()) return;
  feed.asking = true;
  // A request that never answers must not stop the refreshes after it.
  void fetch(endpoint, { cache: 'no-store', signal: AbortSignal.timeout(ASK_TIMEOUT_MS) })
    .then(async (response) => {
      if (!response.ok) return;
      const body: unknown = await response.json();
      for (const listener of feed.listeners) listener(body);
    })
    .catch(() => {
      // Offline or a hiccup: the next round asks again, and the screen keeps what it shows.
    })
    .finally(() => {
      feed.asking = false;
    });
}

/**
 * Listens to the counts of one route handler (`/{locale}/api/notifications`, never the API). The
 * bell and the switcher of a page listen to the same one, so they cost one request a minute
 * between them: the first listener starts the minute timer, the last one stops it. A listener
 * calls `refreshCounts` for the moments of its own (it mounted, the panel opened, the page
 * changed); a request already on its way answers all of them.
 */
export function subscribeCounts(endpoint: string, listener: Listener): () => void {
  let feed = feeds.get(endpoint);
  if (!feed) {
    const created: Feed = {
      listeners: new Set(),
      asking: false,
      timer: setInterval(() => refreshCounts(endpoint), BELL_POLL_MS),
    };
    feeds.set(endpoint, created);
    feed = created;
  }
  feed.listeners.add(listener);
  return () => {
    const current = feeds.get(endpoint);
    if (!current) return;
    current.listeners.delete(listener);
    if (current.listeners.size > 0) return;
    clearInterval(current.timer);
    feeds.delete(endpoint);
  };
}
