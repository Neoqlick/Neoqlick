import { fieldErrorsFor } from './field-errors';

/**
 * What the API's refusals of `PATCH /swipe/profile` mean for the forms of "My profile": the field
 * each one is about (its `path`) and the plain words for it. Pure.
 */

/** The texts of `Swipe.me.save.errors`, by the field they are about. */
const FIELD_TEXT = {
  bio: 'bio',
  interests: 'interests',
  seeking: 'seeking',
  ageMin: 'ages',
  ageMax: 'ages',
  sameCountry: 'sameCountry',
} as const;

/** The same for Swipe's sections. */
export function sectionFieldErrors(
  errors: Record<string, string>,
  text: (key: (typeof FIELD_TEXT)[keyof typeof FIELD_TEXT], max: number) => string,
): Record<string, string> {
  return fieldErrorsFor(FIELD_TEXT, errors, text);
}
