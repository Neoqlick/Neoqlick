/**
 * "Does this form hold changes nobody saved?": what the guard of a section's page compares. Pure,
 * and the form's fields are read as text only (a file is never part of a section's form).
 */

/** The text entries of a form as one comparable string, in the order of the page. */
export function formSnapshot(form: HTMLFormElement): string {
  const entries: [string, string][] = [];
  for (const [key, value] of new FormData(form).entries()) {
    if (typeof value === 'string' && !key.startsWith('$ACTION')) entries.push([key, value]);
  }
  return JSON.stringify(entries);
}

/** Whether the form differs from the snapshot taken when it was last clean. */
export function isDirty(form: HTMLFormElement, clean: string): boolean {
  return formSnapshot(form) !== clean;
}

/**
 * Whether a click leaves the page: a link to another address, not opened apart, not a download and
 * not a click on the same page's anchor. Only these are asked about.
 */
export function leavesPage(
  anchor: Pick<HTMLAnchorElement, 'href' | 'target' | 'hasAttribute'>,
  here: Pick<Location, 'href'>,
): boolean {
  if (anchor.hasAttribute('download')) return false;
  if (anchor.target && anchor.target !== '_self') return false;
  let to: URL;
  let from: URL;
  try {
    to = new URL(anchor.href);
    from = new URL(here.href);
  } catch {
    return false;
  }
  if (to.protocol !== 'http:' && to.protocol !== 'https:') return false;
  return !(to.origin === from.origin && to.pathname === from.pathname && to.search === from.search);
}
