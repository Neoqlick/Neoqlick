'use server';

import { readCirclesRow, type CirclesRow } from './row';

/** The row of circles again, for a tab that comes back: the cards are not touched. */
export async function circlesAction(): Promise<CirclesRow> {
  return readCirclesRow();
}
