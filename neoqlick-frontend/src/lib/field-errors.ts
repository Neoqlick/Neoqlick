import { MAX_INTERESTS } from './videochat-interests';

/**
 * The API's refusals of a profile save, on the inputs they are about. Shared by the apps' "My
 * profile" forms (Swipe's and Videochat's today); each brings its own fields. Pure.
 */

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
    if (key === undefined || Object.hasOwn(result, field)) continue;
    result[field] = text(key, MAX_INTERESTS);
  }
  return result;
}
