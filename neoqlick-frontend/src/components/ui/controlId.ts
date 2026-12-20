/** The control's id: `id` when given, otherwise derived from `name` (`field-en-title` for `en.title`). */
export function controlId(id: string | undefined, name: string | undefined): string {
  if (id) return id;
  return `field-${(name ?? 'control').replace(/[^a-zA-Z0-9_-]+/g, '-')}`;
}
