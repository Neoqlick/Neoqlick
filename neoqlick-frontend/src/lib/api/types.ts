/**
 * Types from the API contract — docs/architecture.md, section 5 (v1).
 * Keep in sync with the backend; the HTTP API is the only contract between the two apps.
 */
import type { Webapp } from '@/lib/webapps';

export type Locale = 'en' | 'es';

/** An account's language: the website's two plus Cruising's four. */
export type AccountLocale = 'en' | 'es' | 'fr' | 'de' | 'it' | 'pt';

export type Role = 'ADMIN' | 'CLIENT';

export type AuthUser = {
  id: string;
  email: string;
  name: string;
  role: Role;
  /** Unique username (shown as @name); only from `GET /auth/me` and account changes. */
  username?: string | null;
  /** Profile photo's file name (`/avatar/<file>`); same sources as `username`. */
  avatar?: string | null;
};

export type AuthTokens = {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: AuthUser;
};

export type Paginated<T> = {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
};

/** `locale`: language of the emails the platform sends the user. */
export type AdminUser = AuthUser & {
  isActive: boolean;
  /** A person of a client company: the company's main client account. */
  memberOfId: string | null;
  locale: 'en' | 'es';
  /** Clients: the Monday summary of their projects. */
  weeklyDigest: boolean;
  /** Clients: the monthly report of their managed website. */
  monthlyReport: boolean;
  /** False for a client account the team prepared that its owner hasn't made theirs yet. */
  registered: boolean;
  /** The web apps it signed up from or uses. */
  apps: Webapp[];
  /** The web app it signed up from; null on neoqlick.com or created by the team. */
  signupApp: Webapp | null;
  createdAt: string;
  /** What hangs from the account (`GET /admin/users/:id` only). */
  owns?: { projects: number; members: number; proposals: number; tickets: number };
};

/** `GET /auth/preferences`: the caller's email preferences. */
export type Preferences = {
  weeklyDigest?: boolean;
  monthlyReport?: boolean;
  /** The language of the emails (read only: `PATCH /auth/me` changes it). */
  locale?: 'en' | 'es';
};

/** Without `password`, the user is emailed a link to choose one. `locale`: language of their emails. */
export type UserInput = {
  email: string;
  name: string;
  password?: string;
  role: Role;
  locale: 'en' | 'es';
  /** A person of a client company: the company's main client account. */
  memberOfId?: string;
};

/** `invitationSent` is only there when a welcome email was due (no password given). */
export type CreatedUser = AdminUser & { invitationSent?: boolean };

export type UserPatch = {
  name?: string;
  password?: string;
  isActive?: boolean;
  role?: Role;
  locale?: 'en' | 'es';
  weeklyDigest?: boolean;
  monthlyReport?: boolean;
};

/** One entry of the RFC 9457 `errors` extension used by the API for validation failures. */
export type ProblemFieldError = {
  path: string;
  message: string;
  /** A `.env` import's line (`POST /cloud/projects/:id/env/import`). */
  line?: number;
  /** The variable's name on that line, when known. */
  key?: string;
};

export type ProblemDetails = {
  type?: string;
  title?: string;
  status?: number;
  detail?: string;
  instance?: string;
  errors?: ProblemFieldError[];
  requestId?: string;
};

/** `POST /auth/login` when the account has two-step verification on: the code comes next. */
export type TwoFactorChallenge = { twoFactorRequired: true; challengeToken: string };

export type LoginResult = AuthTokens | TwoFactorChallenge;

export type TwoFactorStatus = {
  enabled: boolean;
  recoveryCodesLeft: number;
  /** The account can't use its area without it (admins, when the server requires it). */
  required: boolean;
};

/** A signed-in device (`GET /auth/sessions`). `id` is stable across token refreshes. */
export type ActiveSession = {
  id: string;
  userAgent: string | null;
  ip: string | null;
  lastActiveAt: string;
  current: boolean;
  /** Single sign-on: the website (`site`) or app it belongs to; null on the account host. */
  client: string | null;
  /** The account session it came from. */
  parentId: string | null;
};

/** An entry of the caller's own account activity (`GET /auth/activity`). */
export type AccountActivity = {
  action: string;
  at: string;
  details: Record<string, unknown> | null;
};

/** A part of the platform the caller uses (`GET /auth/apps`). */
export type AccountApp = {
  app: 'admin' | 'portal' | 'cloud' | 'meetings' | 'citas' | 'videochat' | 'swipe' | 'cruising';
  count: number;
};

/** One of the account's passkeys (`GET /auth/passkeys`). Never the key. */
export type Passkey = {
  id: string;
  name: string;
  /** `multiDevice`: synced by a password manager; `singleDevice`: only on that device. */
  deviceType: string;
  backedUp: boolean;
  createdAt: string;
  lastUsedAt: string | null;
};

/** WebAuthn options and responses as JSON: passed through between the browser and the API. */
export type WebAuthnJson = Record<string, unknown>;

/** `POST /auth/passkeys/login/options`. */
export type PasskeyLoginOptions = { options: WebAuthnJson; challengeId: string };

export type TwoFactorSetup = { secret: string; otpauthUrl: string };
