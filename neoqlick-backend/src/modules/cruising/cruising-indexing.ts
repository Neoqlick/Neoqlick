import { Prisma } from '../../generated/prisma/client.js';

/**
 * What makes a LIVE spot worth indexing, in one place: the sitemap, the city's spot list and the
 * places list all read it, so the website counts the same spots on every page. A spot is
 * indexable with a description of this many characters (code points, without edge blanks) or with
 * at least one LIVE review. The website holds the same two numbers in `lib/cruising-indexing.ts`.
 */
export const MIN_SPOT_DESCRIPTION = 40;

/** The rule on the numbers the queries below produce; the tests pin the SQL to it. */
export function isSpotIndexable(spot: { descriptionLength: number; reviewCount: number }): boolean {
  return spot.descriptionLength >= MIN_SPOT_DESCRIPTION || spot.reviewCount >= 1;
}

/**
 * The description's length in code points (an emoji is one), without edge spaces. For queries on
 * `cruising_spots` aliased `s`. The text itself is never sent.
 */
export const DESCRIPTION_LENGTH_SQL = Prisma.sql`char_length(btrim(s.description))::int`;

/**
 * True for an indexable spot, for queries on `cruising_spots` aliased `s`. `rating_count` is the
 * count of LIVE reviews, the one the page shows.
 */
export const SPOT_INDEXABLE_SQL = Prisma.sql`(${DESCRIPTION_LENGTH_SQL} >= ${MIN_SPOT_DESCRIPTION}::int OR s.rating_count >= 1)`;

/**
 * True when the spot has an imported venue row, whoever made the spot and whatever its status, for
 * queries on `cruising_spots` aliased `s`: the list, the city and the map show OpenStreetMap's credit
 * by it. An `EXISTS`, so the flag comes with the rows and costs no lookup per spot.
 */
export const OSM_FLAG_SQL = Prisma.sql`EXISTS (SELECT 1 FROM cruising_osm_venues v WHERE v.spot_id = s.id)`;
