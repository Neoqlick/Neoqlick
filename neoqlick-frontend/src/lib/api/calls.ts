import 'server-only';
import { cookies } from 'next/headers';
import { ACCESS_COOKIE } from '@/lib/auth/constants';
import { env } from '@/lib/env';
import { CALL_API_APP, type CallApp, type OpenCall } from '@/lib/calls';
import { apiFetch } from './client';

/** Video calls from a match or a conversation. Shapes mirror the API's calls module. */

export type StartCallInput =
  { app: 'SWIPE'; matchId: string } | { app: 'CRUISING'; conversationId: string };

/** `POST /calls`: a call that will not ring answers exactly as one that will. */
export function startCall(input: StartCallInput) {
  return apiFetch<{ id: string; state: 'RINGING'; ringExpiresAt: string }>('/calls', {
    method: 'POST',
    body: input,
    auth: 'required',
    forwardClientIp: true,
  });
}

/** The person's one open call in an app, or null (a call that has ended is null). */
export async function getCurrentCall(app: CallApp): Promise<OpenCall | null> {
  const { call } = await apiFetch<{ call: (OpenCall & { app: string }) | null }>('/calls/current', {
    auth: 'required',
    forwardClientIp: true,
    query: { app: CALL_API_APP[app] },
  });
  return call;
}

const post = (id: string, action: string, body?: unknown) =>
  apiFetch<void>(`/calls/${encodeURIComponent(id)}/${action}`, {
    method: 'POST',
    body,
    auth: 'required',
    forwardClientIp: true,
  });

export const acceptCall = (id: string) => post(id, 'accept');
export const declineCall = (id: string) => post(id, 'decline');
export const cancelCall = (id: string) => post(id, 'cancel');
export const endCall = (id: string) => post(id, 'end');
export const blockCallPerson = (id: string) => post(id, 'block');

/** The only route that returns a media token (120 seconds): the first join and every rejoin. */
export function getCallToken(id: string) {
  return apiFetch<{ media: { url: string; token: string }; expiresIn: number }>(
    `/calls/${encodeURIComponent(id)}/token`,
    { method: 'POST', auth: 'required', forwardClientIp: true },
  );
}

export const CALL_REPORT_REASONS = {
  swipe: ['MINOR', 'NON_CONSENSUAL', 'ILLEGAL', 'HARASSMENT', 'SPAM', 'OTHER'],
  cruising: ['MINOR', 'NON_CONSENSUAL', 'ILLEGAL', 'DANGER', 'HARASSMENT', 'SPAM', 'OTHER'],
} as const;
export type CallReportReason = (typeof CALL_REPORT_REASONS)[CallApp][number];

export function reportCall(
  id: string,
  input: { reason: CallReportReason; details?: string; block?: boolean },
) {
  return post(id, 'report', input);
}

/**
 * Opens the API's event stream of one app for the person, as the route handler passes it on. The
 * browser never calls this: only the website's route does, with the session cookie.
 */
export async function openCallStream(app: CallApp, signal: AbortSignal): Promise<Response> {
  const token = (await cookies()).get(ACCESS_COOKIE)?.value;
  if (!token) return new Response(null, { status: 401 });
  const url = new URL(`${env.API_URL}/calls/events`);
  url.searchParams.set('app', CALL_API_APP[app]);
  return fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' },
    cache: 'no-store',
    signal,
  });
}
