import { isApiError } from './api/errors';
import { MAX_INTERESTS } from './videochat-interests';

/**
 * What the API's refusals of `PATCH /swipe/profile` mean for the forms of "My profile": the field
 * each one is about (its `path`) and the plain words for it. Pure.
 */

/** The filters are locked while Now is on: 409 `NOW_ACTIVE`, and nothing of the request is written. */
export function isNowActive(error: unknown): boolean {
  return isApiError(error) && error.status === 409 && error.code === 'NOW_ACTIVE';
}

/** The texts of `Swipe.me.save.errors`, by the field they are about. */
const FIELD_TEXT = {
  bio: 'bio',
  interests: 'interests',
  seeking: 'seeking',
  ageMin: 'ages',
  ageMax: 'ages',
  sameCountry: 'sameCountry',
} as const;

/**
 * The API's field errors (keyed by path, `interests.0` too) as messages on the inputs they are
 * about (`fields`: each field and the key of its words). A path that is no field of these forms
 * says nothing here: the caller shows the form's own message. `text(key, max)` writes the words.
 */
export function fieldErrorsFor<Key extends string>(
  fields: Readonly<Record<string, Key>>,
  errors: Record<string, string>,
  text: (key: Key, max: number) => string,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const path of Object.keys(errors)) {
    const field = path.split('.')[0] ?? '';
    const key = Object.hasOwn(fields, field) ? fields[field] : undefined;
    if (key === undefined || field in result) continue;
    result[field] = text(key, MAX_INTERESTS);
  }
  return result;
}

/** The same for Swipe's sections. */
export function sectionFieldErrors(
  errors: Record<string, string>,
  text: (key: (typeof FIELD_TEXT)[keyof typeof FIELD_TEXT], max: number) => string,
): Record<string, string> {
  return fieldErrorsFor(FIELD_TEXT, errors, text);
}
