import 'server-only';
import { apiFetch } from './client';
import { isApiError } from './errors';
import type { Webapp } from '@/lib/webapps';
import type { AdminUser, CreatedUser, Paginated, Role, UserInput, UserPatch } from './types';

/** `app`: accounts that signed up from or use that web app; `q`: part of the name or email. */
export function adminListUsers(
  params: {
    role?: Role;
    page?: number;
    pageSize?: number;
    app?: Webapp;
    q?: string;
  } = {},
) {
  return apiFetch<Paginated<AdminUser>>('/admin/users', {
    auth: 'required',
    query: {
      role: params.role,
      page: params.page,
      pageSize: params.pageSize,
      app: params.app,
      q: params.q,
    },
  });
}

/** The user, or null when there is none. */
export async function adminGetUser(id: string): Promise<AdminUser | null> {
  try {
    return await apiFetch<AdminUser>(`/admin/users/${encodeURIComponent(id)}`, {
      auth: 'required',
    });
  } catch (error) {
    if (isApiError(error) && error.status === 404) return null;
    throw error;
  }
}

export function adminCreateUser(input: UserInput) {
  return apiFetch<CreatedUser>('/admin/users', { method: 'POST', body: input, auth: 'required' });
}

/** Sends (again) the welcome email with a link to choose a password, in the user's language. */
export function adminSendInvitation(id: string) {
  return apiFetch<void>(`/admin/users/${encodeURIComponent(id)}/invitation`, {
    method: 'POST',
    body: {},
    auth: 'required',
  });
}

/** Deletes the account and what hangs from it. */
export function adminDeleteUser(id: string) {
  return apiFetch<void>(`/admin/users/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    auth: 'required',
  });
}

export function adminUpdateUser(id: string, input: UserPatch) {
  return apiFetch<AdminUser>(`/admin/users/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: input,
    auth: 'required',
  });
}
