import 'server-only';
import type { ArchiveItem, MyHighlight, WholeArchiveStep } from '../swipe-highlights';
import { apiFetch } from './client';
import type { SwipeReportReason } from './swipe';

/**
 * The archive and the Destacados of Flashes. The author's own reads work
 * while suspended or on old terms; the writes answer 409 `ARCHIVE_TERMS` until the new rules are
 * accepted. Every call sets `forwardClientIp`: the API limits per visitor. The files go through
 * the website's own routes (`fetchFlashImage`), never to the browser from here.
 */

export type ArchivePage = {
  items: ArchiveItem[];
  page: number;
  totalPages: number;
  /** Saving is paused while the capacity is spent: new Flashes are not archived (`CAP`). */
  paused: boolean;
  pausedReason: string | null;
};

/** The author's ended Flashes with a kept file, 24 a page. */
export function getArchivePage(page: number) {
  return apiFetch<ArchivePage>('/swipe/archive', {
    auth: 'required',
    forwardClientIp: true,
    query: { page },
  });
}

/** Delete several Flashes from the archive (1 to 50 ids, one transaction). */
export function deleteArchived(ids: string[]) {
  return apiFetch<{ deleted: number }>('/swipe/archive/delete', {
    method: 'POST',
    body: { ids },
    auth: 'required',
    forwardClientIp: true,
  });
}

/** One step of "Delete my whole archive": at most 200 Flashes; the caller asks again while `more`. */
export function deleteWholeArchiveStep() {
  return apiFetch<WholeArchiveStep>('/swipe/archive', {
    method: 'DELETE',
    body: { confirm: 'DELETE_ARCHIVE' },
    auth: 'required',
    forwardClientIp: true,
  });
}

/** The author's own Destacados, in their order. */
export async function listMyHighlights(): Promise<MyHighlight[]> {
  return (
    await apiFetch<{ items: MyHighlight[] }>('/swipe/highlights/mine', {
      auth: 'required',
      forwardClientIp: true,
    })
  ).items;
}

/** The cover: one of the Destacado's Flashes, or a square crop of it (fractions of the picture). */
export type CoverInput = { flashId: string; crop?: { x: number; y: number; w: number; h: number } };

export function createHighlight(input: { title: string; flashIds: string[]; cover: CoverInput }) {
  return apiFetch<{ id: string }>('/swipe/highlights', {
    method: 'POST',
    body: input,
    auth: 'required',
    forwardClientIp: true,
  });
}

export type HighlightPatch = {
  title?: string;
  cover?: CoverInput;
  add?: string[];
  remove?: string[];
  order?: string[];
};

/** `deleted: true`: the change took out its last Flash, so the Destacado went with it. */
export function updateHighlight(id: string, patch: HighlightPatch) {
  return apiFetch<{ id: string; deleted?: boolean }>(
    `/swipe/highlights/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: patch,
      auth: 'required',
      forwardClientIp: true,
    },
  );
}

/** 204 for anything: idempotent. The Flashes fall back to the archive rules. */
export function deleteHighlight(id: string) {
  return apiFetch<void>(`/swipe/highlights/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    auth: 'required',
    forwardClientIp: true,
  });
}

/** What a viewer may watch of a Destacado: only the Flashes they may see; 404 when there is none. */
export type HighlightView = {
  id: string;
  title: string;
  nickname: string | null;
  items: { id: string; ref: string; ageDays: number; place?: unknown }[];
};

export function getHighlight(id: string) {
  return apiFetch<HighlightView>(`/swipe/highlights/${encodeURIComponent(id)}`, {
    auth: 'required',
    forwardClientIp: true,
  });
}

/** A report from a Destacado's viewer: allowed when the viewer may see the item now. */
export function reportHighlightItem(
  id: string,
  flashId: string,
  input: { reason: SwipeReportReason; details?: string; block?: boolean },
) {
  return apiFetch<void>(
    `/swipe/highlights/${encodeURIComponent(id)}/items/${encodeURIComponent(flashId)}/report`,
    { method: 'POST', body: input, auth: 'required', forwardClientIp: true },
  );
}

/** Blocks the author of a Destacado the viewer may see now (no served view needed). */
export function blockHighlightAuthor(highlightId: string) {
  return apiFetch<void>('/swipe/people/block', {
    method: 'POST',
    body: { highlightId },
    auth: 'required',
    forwardClientIp: true,
  });
}
