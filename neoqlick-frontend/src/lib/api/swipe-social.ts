import 'server-only';
import {
  VIEWERS_MAX_PAGES,
  VIEWERS_PAGE_SIZE,
  type FlashAudience,
  type FlashMode,
  type FlashStatus,
  type ReactionKind,
} from '../swipe-flash';
import { apiFetch } from './client';

/**
 * Swipe's social features, Flash first (architecture 6.2.1 and 10.8). Shapes mirror the API's
 * Flash routes. Every call sets `forwardClientIp`: the API limits per visitor, and without it
 * every member would share the web server's address.
 */

/** One of my Flashes. `views` is how many people are in its list: null unless it is live. */
export type MyFlash = {
  id: string;
  ref: string;
  status: FlashStatus;
  viewMode: FlashMode;
  audience: FlashAudience;
  expiresAt: string;
  views: number | null;
};

/** A person in the list of one of my live Flashes: the name they opened it with, and their reaction. */
export type FlashViewer = { ref: string; nickname: string; reaction: ReactionKind | null };

/** Publishes a Flash; the two ticks are sent as the API reads them (`"true"`). */
export function publishFlash(file: File, input: { viewMode: FlashMode; audience: FlashAudience }) {
  const form = new FormData();
  form.set('file', file, 'flash.jpg');
  form.set('consent', 'true');
  form.set('ackScreenshots', 'true');
  form.set('viewMode', input.viewMode);
  form.set('audience', input.audience);
  return apiFetch<Omit<MyFlash, 'views'>>('/swipe/flashes', {
    method: 'POST',
    body: form,
    auth: 'required',
    forwardClientIp: true,
    signal: AbortSignal.timeout(30_000),
  });
}

/** My Flashes, newest first. Never off on the API: it answers while the feature is closed. */
export async function listMyFlashes(): Promise<MyFlash[]> {
  return (
    await apiFetch<{ items: MyFlash[] }>('/swipe/flashes/mine', {
      auth: 'required',
      forwardClientIp: true,
    })
  ).items;
}

export { VIEWERS_MAX_PAGES, VIEWERS_PAGE_SIZE };

type ViewersPage = { items: FlashViewer[]; total: number; totalPages: number };

/** The people of a live Flash as the page shows them: `pages` is how many pages of 100 it read. */
export type FlashViewers = { items: FlashViewer[]; total: number; pages: number };

/**
 * Who opened one of my live Flashes, by name, with their reaction: the first `pages` pages of 100
 * (one unless the person asked to see more), in the API's order (by name, then by id). Each page
 * is its own snapshot, so a person who moved between two reads is shown once.
 */
export async function listFlashViewers(id: string, pages = 1): Promise<FlashViewers> {
  const read = (page: number) =>
    apiFetch<ViewersPage>(`/swipe/flashes/${encodeURIComponent(id)}/viewers`, {
      auth: 'required',
      forwardClientIp: true,
      query: { page, pageSize: VIEWERS_PAGE_SIZE },
    });
  const first = await read(1);
  const wanted = Math.min(Math.max(1, Math.trunc(pages)), VIEWERS_MAX_PAGES, first.totalPages);
  const rest = await Promise.all(
    Array.from({ length: Math.max(0, wanted - 1) }, (_, index) => read(index + 2)),
  );
  const seen = new Set<string>();
  const items = [first, ...rest]
    .flatMap((page) => page.items)
    .filter((viewer) => !seen.has(viewer.ref) && Boolean(seen.add(viewer.ref)));
  return { items, total: rest.at(-1)?.total ?? first.total, pages: Math.max(1, wanted) };
}

/** Ends a Flash of mine, in any state: 204. Never off on the API. */
export function deleteFlash(id: string) {
  return apiFetch<void>(`/swipe/flashes/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    auth: 'required',
    forwardClientIp: true,
  });
}

/** Blocks a person of the list of my Flash, in the three apps (their account id is never sent). */
export function blockFlashViewer(flashId: string, viewerRef: string) {
  return apiFetch<void>('/swipe/people/block', {
    method: 'POST',
    body: { flashId, viewerRef },
    auth: 'required',
    forwardClientIp: true,
  });
}
