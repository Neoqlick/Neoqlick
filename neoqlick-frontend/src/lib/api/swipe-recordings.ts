import 'server-only';
import { cookies } from 'next/headers';
import { ACCESS_COOKIE } from '@/lib/auth/constants';
import { env } from '@/lib/env';
import type { AdminLiveRecording, LiveRecording } from '../live-recording';
import { forwardableRange } from '../cruising-media';
import { apiFetch } from './client';

/** The host's private archive of recorded Lives, and the team's held ones. */

export type RecordingsPage = { items: LiveRecording[]; next: string | null };

export function listLiveRecordings(after?: string): Promise<RecordingsPage> {
  return apiFetch<RecordingsPage>('/swipe/live-recordings', {
    auth: 'required',
    ...(after ? { query: { after } } : {}),
  });
}

export function getLiveRecording(id: string): Promise<LiveRecording> {
  return apiFetch<LiveRecording>(`/swipe/live-recordings/${encodeURIComponent(id)}`, {
    auth: 'required',
  });
}

export function deleteLiveRecording(id: string) {
  return apiFetch<void>(`/swipe/live-recordings/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    auth: 'required',
  });
}

export async function listAdminLiveRecordings(): Promise<AdminLiveRecording[]> {
  return (
    await apiFetch<{ items: AdminLiveRecording[] }>('/admin/swipe/live-recordings', {
      auth: 'required',
    })
  ).items;
}

export function releaseAdminLiveRecording(id: string) {
  return apiFetch<void>(`/admin/swipe/live-recordings/${encodeURIComponent(id)}/release`, {
    method: 'POST',
    auth: 'required',
  });
}

export function deleteAdminLiveRecording(id: string) {
  return apiFetch<void>(`/admin/swipe/live-recordings/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    auth: 'required',
  });
}

const PRIVATE = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex',
} as const;

/** The statuses of the API that reach the browser as they are; anything else is a 502. */
const PASSED = [200, 206, 401, 403, 404, 416, 503];
const COPIED = [
  'Content-Type',
  'Content-Length',
  'Content-Range',
  'Accept-Ranges',
  'Content-Disposition',
  'ETag',
  'Last-Modified',
  'Vary',
];

/**
 * A recording's video, passed on as the API answers it: the status, the headers of the bytes and the
 * body, which streams. `Range` and `If-Range` go along so that a player can seek; there is no
 * address that works without the session.
 */
export async function fetchRecordingVideo(
  path: string,
  request: Request,
  download: boolean,
): Promise<Response> {
  const token = (await cookies()).get(ACCESS_COOKIE)?.value;
  if (!token) return new Response(null, { status: 401, headers: PRIVATE });
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  const range = forwardableRange(request.headers.get('range'));
  if (range) {
    headers.Range = range;
    const ifRange = request.headers.get('if-range');
    if (ifRange) headers['If-Range'] = ifRange;
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  request.signal.addEventListener('abort', abort);
  const timer = setTimeout(abort, 15_000);
  let upstream: Response;
  try {
    upstream = await fetch(`${env.API_URL}${path}${download ? '?download=1' : ''}`, {
      headers,
      cache: 'no-store',
      signal: controller.signal,
    });
  } catch {
    return new Response(null, { status: 502, headers: PRIVATE });
  } finally {
    clearTimeout(timer);
  }
  const status = PASSED.includes(upstream.status) ? upstream.status : 502;
  if ((status !== 200 && status !== 206) || !upstream.body) {
    await upstream.body?.cancel().catch(() => undefined);
    const refusal = new Headers(PRIVATE);
    // A range that is not there says how long the file is.
    const length = upstream.headers.get('Content-Range');
    if (status === 416 && length) refusal.set('Content-Range', length);
    return new Response(null, { status, headers: refusal });
  }
  const out = new Headers(PRIVATE);
  for (const name of COPIED) {
    const value = upstream.headers.get(name);
    if (value) out.set(name, value);
  }
  if (!out.has('Accept-Ranges')) out.set('Accept-Ranges', 'bytes');
  if (!out.has('Content-Disposition')) out.set('Content-Disposition', 'inline');
  return new Response(upstream.body, { status, headers: out });
}
