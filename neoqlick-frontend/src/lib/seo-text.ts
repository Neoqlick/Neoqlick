/**
 * The length rules of what search engines show: a title of 60 characters or fewer and a description
 * of 155 or fewer. A page gives its wordings from the richest to the shortest and the first that
 * fits is used (a long city name takes the shorter one). Pure: the pages and the tests share it.
 */

export const TITLE_MAX = 60;
export const DESCRIPTION_MAX = 155;

/** The start of a text, whole words, an ellipsis when cut, never longer than `max`. */
export function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s.,;:–·-]+$/, '')}…`;
}

/**
 * The first wording of a title that fits in 60 characters, with the brand ("· Neoqlick") after it
 * when that still fits. When none fits, the shortest is cut at a word.
 */
export function fitTitle(candidates: readonly string[], brand?: string): string {
  for (const candidate of candidates) {
    const title = candidate.trim();
    if (title.length > TITLE_MAX) continue;
    const branded = brand ? `${title} · ${brand}` : title;
    return branded.length <= TITLE_MAX ? branded : title;
  }
  return clip(candidates[candidates.length - 1] ?? '', TITLE_MAX);
}

/** The first wording of a description that fits in 155 characters; else the shortest, cut at a word. */
export function fitDescription(candidates: readonly string[]): string {
  for (const candidate of candidates) {
    const text = candidate.replace(/\s+/g, ' ').trim();
    if (text.length <= DESCRIPTION_MAX) return text;
  }
  return clip(candidates[candidates.length - 1] ?? '', DESCRIPTION_MAX);
}
