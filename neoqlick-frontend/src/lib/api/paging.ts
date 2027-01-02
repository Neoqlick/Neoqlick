import { isApiError } from './errors';

/** A page of a list the API pages: `nextCursor` goes back as `after`, null on the last page. */
export type Page<T> = { items: T[]; nextCursor: string | null };

/**
 * A cursor read from an address. It is opaque: only its size and its characters are checked here
 * (the API says whether it is one of its own), so that nothing odd travels to the API or back
 * into a link. Anything else is no cursor and the list starts at its first page.
 */
export function cleanCursor(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 200) return undefined;
  return /^[\w:.+\-=]+$/.test(raw) ? raw : undefined;
}

/**
 * One page after a cursor. A cursor the API refuses (a 400: it is stale, edited or made up) must
 * not break the page: the first page is shown instead.
 */
export async function pageOrFirst<T>(
  load: (after?: string) => Promise<Page<T>>,
  after?: string,
): Promise<Page<T>> {
  if (!after) return load();
  try {
    return await load(after);
  } catch (error) {
    if (isApiError(error) && error.status === 400) return load();
    throw error;
  }
}

/** The answer of a paged list, whatever an older API left out. */
export function toPage<T>(answer: { items: T[]; nextCursor?: string | null }): Page<T> {
  return { items: answer.items, nextCursor: answer.nextCursor ?? null };
}
