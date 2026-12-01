import type { ProblemDetails, ProblemFieldError } from './types';

/**
 * Error thrown by `apiFetch` for any non-2xx response (built from the RFC 9457 problem+json body)
 * and for network failures (status 503, "API unreachable").
 *
 * This module has no `server-only` marker so `isApiError` can be shared, but it is only ever
 * instantiated on the server.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly title: string;
  readonly detail: string | undefined;
  readonly errors: ProblemFieldError[];
  readonly requestId: string | undefined;
  readonly code: string | undefined;

  constructor(status: number, problem: ProblemDetails = {}) {
    const title = problem.title ?? `HTTP ${status}`;
    super(problem.detail ? `${title}: ${problem.detail}` : title);
    this.name = 'ApiError';
    this.status = status;
    this.title = title;
    this.detail = problem.detail;
    this.errors = Array.isArray(problem.errors) ? problem.errors : [];
    this.requestId = problem.requestId;
    this.code = typeof problem.code === 'string' ? problem.code : undefined;
  }

  /** Field errors keyed by their top-level path (`translations.0.title` → `translations.0.title`). */
  get fieldErrors(): Record<string, string> {
    const result: Record<string, string> = {};
    for (const error of this.errors) {
      const key = error.path || '_form';
      if (!(key in result)) result[key] = error.message;
    }
    return result;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

export function isNotFound(error: unknown): boolean {
  return isApiError(error) && error.status === 404;
}

/** The API refused (or didn't get) the Cloudflare Turnstile token (architecture 4.3). */
export function isCaptchaError(error: unknown): boolean {
  return isApiError(error) && error.status === 400 && error.fieldErrors.captcha !== undefined;
}

/** The field error's message when the API refuses a new password found in a data breach (4.3). */
export const BREACHED_PASSWORD = 'breached';

/** The API refused a new password found in a known data breach (architecture 4.3). */
export function isBreachedPasswordError(error: unknown, field = 'password'): boolean {
  if (!isApiError(error) || error.status !== 400) return false;
  return error.fieldErrors[field] === BREACHED_PASSWORD;
}

/** The API refused an address of a disposable email service (architecture 4.3). */
export function isDisposableEmailError(error: unknown): boolean {
  return isApiError(error) && error.status === 400 && error.fieldErrors.email === 'disposable';
}

/** An app's entry refused because the account has no age or no username valid in every app (5.5). */
export function isAccountIncomplete(error: unknown): boolean {
  return isApiError(error) && error.status === 409 && error.code === 'ACCOUNT_INCOMPLETE';
}

/**
 * A change of gender, country or the year of birth refused because the person's Now (Swipe's
 * availability) is on: those fields are locked while it runs (architecture 6.2.1.1, rule 10).
 */
export function isNowActive(error: unknown): boolean {
  return isApiError(error) && error.status === 409 && error.code === 'NOW_ACTIVE';
}
