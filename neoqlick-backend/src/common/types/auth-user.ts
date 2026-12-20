import type { AccountLocale } from '../schemas/common.schemas.js';

export type UserRole = 'ADMIN' | 'CLIENT';

/** The authenticated caller, attached to `request.user` by JwtAuthGuard. */
export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  /** Unique username (`GET /auth/me` and account changes only; not in the token). */
  username?: string | null;
  /** Profile photo's file name (`/avatar/<file>` on the website); same sources as `username`. */
  avatar?: string | null;
  /**
   * The account's language (the emails and, in Cruising, the notifications): all seven, as the
   * account stores it. `GET /auth/me` only, like `username`; not in the token.
   */
  locale?: AccountLocale;
  /** Session (refresh-token family) the access token was issued for; absent in older tokens. */
  sessionId?: string;
}

/** Claims carried by the access token (JWT, HS256). */
export interface AccessTokenPayload {
  sub: string;
  email: string;
  name: string;
  role: UserRole;
  /** Refresh-token family: identifies the signed-in device. */
  sid?: string;
}
