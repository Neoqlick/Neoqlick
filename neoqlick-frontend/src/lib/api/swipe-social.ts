import 'server-only';
import type { FlashAudience, FlashMode, FlashStatus, ReactionKind } from '../swipe-flash';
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

/** The most the API sends in one page of a list. */
export const VIEWERS_PAGE_SIZE = 100;

/** Who opened one of my live Flashes, by name, with their reaction (the first page of 100). */
export async function listFlashViewers(
  id: string,
): Promise<{ items: FlashViewer[]; total: number }> {
  const page = await apiFetch<{ items: FlashViewer[]; total: number }>(
    `/swipe/flashes/${encodeURIComponent(id)}/viewers`,
    {
      auth: 'required',
      forwardClientIp: true,
      query: { page: 1, pageSize: VIEWERS_PAGE_SIZE },
    },
  );
  return { items: page.items, total: page.total };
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
