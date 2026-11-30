/**
 * Gender and country belong to the account and any app's settings form may edit them (architecture
 * 5.5). A form must never overwrite them with what it did not show or the person did not change,
 * so each is sent only when its value differs from the one the form was opened with (a hidden
 * `<name>Was` input). Pure, shared by every form's action.
 */

/**
 * What to send for the field `name`: `undefined` to leave it alone (the form has no such field,
 * or it is as it was, or the value is not one of `valid`), `null` to clear it, else the value.
 */
export function sharedChange<T extends string = string>(
  formData: FormData,
  name: string,
  valid: (value: string) => boolean,
): T | null | undefined {
  const raw = formData.get(name);
  if (typeof raw !== 'string') return undefined;
  const was = formData.get(`${name}Was`);
  const now = raw.trim();
  if (now === (typeof was === 'string' ? was : '')) return undefined;
  if (now === '') return null;
  return valid(now) ? (now as T) : undefined;
}
