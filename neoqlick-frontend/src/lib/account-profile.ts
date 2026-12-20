/**
 * The account's shared profile: the username's rule, the date of birth's
 * checks and the way the API's refusals map to the form's fields. Pure, so forms, actions and tests
 * share them (no `server-only`).
 */
import { routing, type AppLocale } from '@/i18n/routing';
import { ApiError } from './api/errors';

/** Cruising's pattern, so one username works in all three apps. */
export const USERNAME = /^[a-z0-9_]{3,20}$/;

/** A typed username as it is saved: trimmed, lower-case, without a leading `@`. */
export function normalizeUsername(value: string | null | undefined): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/^@/, '');
}

/**
 * The language the account's Language select shows: the one saved on the account (all seven). An
 * API that does not say (an older one), or a value that is not one of the seven, leaves the page's
 * language as the best guess, and English when that is not one either.
 */
export function accountLanguage(saved: string | undefined, page: string): AppLocale {
  return [saved, page].find(isAppLocale) ?? routing.defaultLocale;
}

/** Whether a value is one of the seven languages an account may be set to. */
export function isAppLocale(value: unknown): value is AppLocale {
  return (routing.locales as readonly unknown[]).includes(value);
}

export const MIN_AGE = 18;
export const MAX_AGE = 120;

export type BirthDateProblem = 'required' | 'invalid' | 'underage';

/** Whole years between a `YYYY-MM-DD` date of birth and `now` (UTC). */
function ageOn(year: number, month: number, day: number, now: Date): number {
  let age = now.getUTCFullYear() - year;
  const before =
    now.getUTCMonth() + 1 < month || (now.getUTCMonth() + 1 === month && now.getUTCDate() < day);
  if (before) age -= 1;
  return age;
}

/**
 * What is wrong with a typed date of birth, or null when it is a real date of someone between 18
 * and 120. The API checks it again; this saves a round trip and keeps the form's message.
 */
export function birthDateProblem(value: string, now: Date = new Date()): BirthDateProblem | null {
  if (!value) return 'required';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return 'invalid';
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return 'invalid';
  }
  const age = ageOn(year, month, day, now);
  if (age < 0 || age > MAX_AGE) return 'invalid';
  return age < MIN_AGE ? 'underage' : null;
}

/** What the API's answer to a date of birth says: 403 is under 18, 400 on `birthDate` is invalid. */
export function birthDateRefusal(error: unknown): 'underage' | 'invalid' | null {
  if (!(error instanceof ApiError)) return null;
  if (error.status === 403) return 'underage';
  if (error.status === 400 && error.fieldErrors.birthDate !== undefined) return 'invalid';
  return null;
}

/**
 * A taken or refused username, or null for any other answer: 409 with `code: USERNAME_TAKEN`, or
 * 400 on `username`. A bare 409 is no longer "taken" (it can be ALREADY_SET).
 */
export function usernameRefusal(error: unknown): 'taken' | 'reserved' | null {
  if (!(error instanceof ApiError)) return null;
  if (error.status === 409 && error.code === 'USERNAME_TAKEN') return 'taken';
  if (error.status === 400 && error.fieldErrors.username !== undefined) return 'reserved';
  return null;
}

/** The completion page's value was already set (another tab finished it): 409 `ALREADY_SET`. */
export function isAlreadySet(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409 && error.code === 'ALREADY_SET';
}
