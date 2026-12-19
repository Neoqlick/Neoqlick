import 'server-only';
import type {
  AdultApp,
  BlockedMember,
  SeriousCategory,
  SharedSuspensionDuration,
} from '@/lib/adult';
import { API_LINK_APP, type AdultLinks, type LinkApp } from '@/lib/linked-profiles';
import { apiFetch } from './client';
import { isApiError } from './errors';

/** The shared 18+ safety API: `/adult/*` and `/admin/adult/*`. */

export type AdultVerificationStatus = 'NONE' | 'PENDING' | 'APPROVED' | 'REJECTED';

/** What was sent: the new photo (`BODY`) or, in rows made before, the paper (`PAPER`). */
export type AdultVerificationMethod = 'PAPER' | 'BODY';

export type AdultVerification = {
  status: AdultVerificationStatus;
  method: AdultVerificationMethod | null;
  sourceApp: AdultApp | null;
  verifiedAt: string | null;
  sentAt: string | null;
  note: string | null;
  hasPhoto: boolean;
};

/** My verification, for the page of any of the three apps; never cached. */
export function getAdultVerification() {
  return apiFetch<AdultVerification>('/adult/verification', {
    auth: 'required',
    cache: 'no-store',
  });
}

/**
 * One verification for the three apps; `app` is where it is sent from. The person's consent is
 * the literal `true` the API asks for next to the file.
 */
export function uploadAdultVerification(app: AdultApp, file: File) {
  const form = new FormData();
  form.set('file', file, file.name || 'verification.jpg');
  form.set('consent', 'true');
  return apiFetch<AdultVerification>('/adult/verification', {
    method: 'POST',
    body: form,
    query: { app },
    auth: 'required',
    signal: AbortSignal.timeout(30_000),
  });
}

/** The member withdraws their verification (204 also when there is nothing to withdraw). */
export function withdrawMyAdultVerification() {
  return apiFetch<void>('/adult/verification', { method: 'DELETE', auth: 'required' });
}

/** The blocks of the person, named as `app` knows the blocked people. */
export async function listAdultBlocks(app: AdultApp): Promise<BlockedMember[]> {
  return (
    await apiFetch<{ items: BlockedMember[] }>('/adult/blocks', {
      query: { app },
      auth: 'required',
    })
  ).items;
}

/** Lifts a block in all three apps. */
export function unblockAdult(ref: string) {
  return apiFetch<void>(`/adult/blocks/${encodeURIComponent(ref)}`, {
    method: 'DELETE',
    auth: 'required',
  });
}

/** My "Also on" switches and whether each link shows now; never cached. */
export function getAdultLinks() {
  return apiFetch<AdultLinks>('/adult/links', { auth: 'required', cache: 'no-store' });
}

/**
 * Turns one "Also on" switch on (with the version of the text the person read) or off. Turning
 * off needs no version. 409 `LINKS_TEXT_CHANGED`, `NOT_ENTERED` or `LINKS_UNAVAILABLE` on a
 * turn-on.
 */
export function setAdultLink(app: LinkApp, input: { enabled: boolean; textVersion: string }) {
  return apiFetch<void>(`/adult/links/${API_LINK_APP[app]}`, {
    method: 'PUT',
    body: input.enabled ? { enabled: true, textVersion: input.textVersion } : { enabled: false },
    auth: 'required',
  });
}

// ---- Admin -----------------------------------------------------------------------------------------

export type AdultAppSummary = {
  app: AdultApp;
  enteredAt: string | null;
  name: string | null;
  reportsReceived: {
    open: number;
    dismissed: number;
    actioned: number;
    byReason: Record<string, number>;
  };
  reportsMade: number;
  suspension: {
    since: string;
    until: string | null;
    reason: string | null;
    category: string | null;
    shared: boolean;
  } | null;
};

export type AdultSharedSuspension = {
  id: string;
  category: string;
  sourceApp: AdultApp | null;
  reason: string | null;
  until: string | null;
  createdAt: string;
  by: { id: string; name: string } | null;
  liftedAt: string | null;
  liftedBy: { id: string; name: string } | null;
  liftReason: string | null;
  active: boolean;
};

export type AdultUserOverview = {
  userId: string;
  name: string;
  email: string;
  apps: AdultAppSummary[];
  sharedSuspensions: AdultSharedSuspension[];
  blockedBy: number;
  verification: {
    status: AdultVerificationStatus;
    sourceApp: AdultApp | null;
    verifiedName: string | null;
    sentAt: string | null;
    decidedAt: string | null;
    hasPhoto: boolean;
    history: { action: string; at: string; by: string | null; details: unknown }[];
  } | null;
  link: null;
};

/** Null when the person entered none of the three apps (HTTP 404). */
export async function getAdultUserOverview(userId: string): Promise<AdultUserOverview | null> {
  try {
    return await apiFetch<AdultUserOverview>(`/admin/adult/users/${encodeURIComponent(userId)}`, {
      auth: 'required',
    });
  } catch (error) {
    if (isApiError(error) && (error.status === 404 || error.status === 400)) return null;
    throw error;
  }
}

/** A public photo of the person the team compares the verification photo with. */
export type AdultPublicPhotoRef = { app: AdultApp; kind: 'photo' | 'file'; id: string };

export type AdultPendingVerification = {
  userId: string;
  name: string;
  email: string;
  memberSince: string;
  names: { cruising: string | null; username: string | null };
  method: AdultVerificationMethod | null;
  /** The name on the paper of an old row; `null` for the new photo. */
  verifiedName: string | null;
  sourceApp: AdultApp | null;
  sentAt: string | null;
  publicPhotos: AdultPublicPhotoRef[];
};

export async function listAdultVerifications(): Promise<AdultPendingVerification[]> {
  return (
    await apiFetch<{ items: AdultPendingVerification[] }>('/admin/adult/verifications', {
      auth: 'required',
      cache: 'no-store',
    })
  ).items;
}

export type AdultVerificationOutcome = 'APPROVE' | 'REJECT' | 'MINOR';

/** The team's decision; `MINOR` sets a possible minor apart (quarantine and suspension). */
export function decideAdultVerification(
  userId: string,
  outcome: AdultVerificationOutcome,
  note?: string,
) {
  return apiFetch<void>(`/admin/adult/verifications/${encodeURIComponent(userId)}`, {
    method: 'POST',
    body: { outcome, ...(note ? { note } : {}) },
    auth: 'required',
  });
}

/** Lets the member see their approved photo again for 7 days (they wrote from their own address). */
export function grantAdultVerificationCopy(userId: string) {
  return apiFetch<void>(`/admin/adult/verifications/${encodeURIComponent(userId)}/copy`, {
    method: 'PUT',
    body: { fromAccountEmail: true },
    auth: 'required',
  });
}

export type QuarantineState = 'DECISION_HOLD' | 'MOVING' | 'QUARANTINED';

/** Metadata only: no route serves a held or quarantined file. */
export type AdultQuarantineItem = {
  id: string;
  state: QuarantineState;
  userId: string;
  sourceApp: AdultApp | null;
  createdAt: string;
  deleteAfter: string;
  suspendedAt: string | null;
  reportedAt: string | null;
  authorityRef: string | null;
  holdUntil: string | null;
  /** Still moving, or quarantined and the suspension did not start: press the action again. */
  unfinished: boolean;
};

export async function listAdultQuarantine(): Promise<AdultQuarantineItem[]> {
  return (
    await apiFetch<{ items: AdultQuarantineItem[] }>('/admin/adult/quarantine', {
      auth: 'required',
      cache: 'no-store',
    })
  ).items;
}

/** Records that the team reported the case to the authorities. */
export function reportAdultQuarantine(id: string, authorityRef: string) {
  return apiFetch<void>(`/admin/adult/quarantine/${encodeURIComponent(id)}/report`, {
    method: 'PUT',
    body: { authorityRef },
    auth: 'required',
  });
}

/** Keeps a quarantined file past its 90 days (an authority asked). */
export function holdAdultQuarantine(id: string, holdUntil: string, note: string) {
  return apiFetch<void>(`/admin/adult/quarantine/${encodeURIComponent(id)}/hold`, {
    method: 'PUT',
    body: { holdUntil, note },
    auth: 'required',
  });
}

/** Withdraws the verification in the three apps. */
export function withdrawAdultVerification(userId: string, reason?: string) {
  return apiFetch<void>(`/admin/adult/users/${encodeURIComponent(userId)}/verification`, {
    method: 'DELETE',
    body: reason ? { reason } : {},
    auth: 'required',
  });
}

export function suspendAdultUser(
  userId: string,
  input: {
    category: SeriousCategory;
    sourceApp: AdultApp;
    reason: string;
    duration: SharedSuspensionDuration;
  },
) {
  return apiFetch<void>(`/admin/adult/users/${encodeURIComponent(userId)}/suspension`, {
    method: 'POST',
    body: input,
    auth: 'required',
  });
}

/**
 * `noAuthorityHold`: the confirmation that no authority asked to keep the photo; a possible-minor
 * case that was reported answers 400 `AUTHORITY_HOLD_CONFIRMATION_REQUIRED` without it.
 */
export function liftAdultSuspension(userId: string, reason: string, noAuthorityHold = false) {
  return apiFetch<void>(`/admin/adult/users/${encodeURIComponent(userId)}/suspension`, {
    method: 'DELETE',
    body: { reason, ...(noAuthorityHold ? { noAuthorityHold: true } : {}) },
    auth: 'required',
  });
}

export type ReviewSuspension = {
  app: AdultApp;
  userId: string;
  name: string;
  email: string;
  appName: string | null;
  reportReason: string;
  reason: string | null;
  suspendedAt: string;
  until: string | null;
};

export async function listReviewSuspensions(): Promise<ReviewSuspension[]> {
  return (
    await apiFetch<{ items: ReviewSuspension[] }>('/admin/adult/review-suspensions', {
      auth: 'required',
    })
  ).items;
}

export function shareReviewSuspension(app: AdultApp, userId: string) {
  return apiFetch<void>(
    `/admin/adult/review-suspensions/${encodeURIComponent(app)}/${encodeURIComponent(userId)}/share`,
    { method: 'POST', body: {}, auth: 'required' },
  );
}

export function keepReviewSuspension(app: AdultApp, userId: string) {
  return apiFetch<void>(
    `/admin/adult/review-suspensions/${encodeURIComponent(app)}/${encodeURIComponent(userId)}/keep`,
    { method: 'POST', auth: 'required' },
  );
}

/** After an accepted appeal by email. 404 when no row matches. */
export function deleteBannedEmail(email: string) {
  return apiFetch<void>('/admin/adult/banned-emails', {
    method: 'DELETE',
    body: { email },
    auth: 'required',
  });
}
