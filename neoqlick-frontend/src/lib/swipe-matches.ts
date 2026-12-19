import { cache } from 'react';
import { listSwipeMatches } from '@/lib/api/swipe';

/** The matches, read once per request: the layout's list and the list page share one call. */
export const listMatches = cache(listSwipeMatches);
