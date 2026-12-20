import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, type APIRequestContext } from '@playwright/test';
import { adminHeaders, API_URL } from './helpers';

/**
 * Runs one SQL statement on the stack's database and returns its rows as text (psql `-At`, fields
 * separated by `|`). The imported venues cannot be made through the API without a real extract, so
 * the specs of the import write their rows here, and remove them afterwards.
 *
 * In CI the database is reachable at `DATABASE_URL`. On a machine without `psql`, name the
 * database's container with `E2E_DB_CONTAINER` (and `E2E_DB_USER` / `E2E_DB_NAME` when they are
 * not `neoqlick`).
 */
export function sql(statement: string): string {
  const container = process.env.E2E_DB_CONTAINER;
  if (container) {
    return execFileSync(
      'docker',
      [
        'exec',
        '-i',
        container,
        'psql',
        '-U',
        process.env.E2E_DB_USER ?? 'neoqlick',
        '-d',
        process.env.E2E_DB_NAME ?? 'neoqlick',
        '-v',
        'ON_ERROR_STOP=1',
        '-At',
        '-c',
        statement,
      ],
      { encoding: 'utf8' },
    ).trim();
  }
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL (or E2E_DB_CONTAINER) is needed to seed the import');
  // The connection goes in the environment, not on the command line: a failure of `psql` repeats
  // its arguments in the message, and the password must not be in it.
  return execFileSync('psql', ['-v', 'ON_ERROR_STOP=1', '-At', '-c', statement], {
    encoding: 'utf8',
    env: { ...process.env, ...pgEnvironment(url) },
  }).trim();
}

/** The parts of a `postgresql://user:password@host:port/database` address, as `psql` reads them. */
export function pgEnvironment(url: string): Record<string, string> {
  const parsed = new URL(url);
  return {
    PGHOST: parsed.hostname,
    PGPORT: parsed.port || '5432',
    PGUSER: decodeURIComponent(parsed.username),
    PGPASSWORD: decodeURIComponent(parsed.password),
    PGDATABASE: decodeURIComponent(parsed.pathname.replace(/^\//, '')),
  };
}

/** A string as an SQL literal. */
const lit = (value: string) => `'${value.replaceAll("'", "''")}'`;

export type SeededVenue = {
  /** The venue row's id (the admin pages' address). */
  id: string;
  spotId: string;
  slug: string;
  name: string;
  osmId: number;
};

type VenueOptions = {
  name: string;
  /** `LIVE` for what the public sees, `PENDING` for the queue. */
  status: 'LIVE' | 'PENDING';
  city?: string;
  type?: 'SAUNA' | 'BAR_CLUB' | 'CINEMA';
  website?: string;
  nearSchool?: boolean;
  needsCity?: boolean;
  /** CHANGED: newer tags wait for the team. */
  change?: 'NONE' | 'CHANGED';
  incomingName?: string;
  lat?: number;
  lng?: number;
};

let nextId = 4_000_000_000 + Math.floor(Math.random() * 1_000_000);

/**
 * Makes an imported venue the way a run leaves it: a spot with no description, made by the team's
 * API and then set to `status`, and the venue row that links to it with the import's own fields.
 */
export async function seedVenue(
  request: APIRequestContext,
  options: VenueOptions,
): Promise<SeededVenue> {
  const lat = options.lat ?? 36 + Math.random();
  const lng = options.lng ?? -5 + Math.random();
  const city = options.city ?? 'Cádiz';
  const created = await request.post(`${API_URL}/admin/cruising/spots`, {
    headers: await adminHeaders(),
    data: {
      name: options.name,
      type: options.type ?? 'SAUNA',
      lat,
      lng,
      countryCode: 'ES',
      city: options.needsCity ? 'Unknown' : city,
      description: 'To be emptied',
    },
  });
  expect(created.ok(), await created.text()).toBeTruthy();
  const { id: spotId, slug } = (await created.json()) as { id: string; slug: string };
  sql(
    `UPDATE cruising_spots SET description = '', status = '${options.status}'` +
      `${options.needsCity ? ", city = ''" : ''} WHERE id = ${lit(spotId)}`,
  );
  const id = randomUUID();
  const osmId = nextId++;
  const type = options.type ?? 'SAUNA';
  // The tags a run stores: what makes the kind, the name, the city it found and the website.
  const kindTag = {
    SAUNA: { leisure: 'sauna' },
    BAR_CLUB: { amenity: 'bar' },
    CINEMA: { amenity: 'cinema' },
  }[type];
  const tags = {
    ...kindTag,
    gay: 'yes',
    name: options.name,
    ...(options.needsCity ? {} : { _city: city }),
    ...(options.website ? { website: options.website } : {}),
  };
  const incoming =
    options.change === 'CHANGED'
      ? `${lit(JSON.stringify({ ...tags, name: options.incomingName ?? `${options.name} II` }))}::jsonb`
      : 'NULL';
  const run = randomUUID();
  sql(
    `INSERT INTO cruising_osm_venues (id, osm_type, osm_id, osm_version, osm_edited_at, country_code, lat, lng, tags, ` +
      `state, origin, osm_fields, spot_id, applied_hash, change, incoming_tags, incoming_version, incoming_lat, incoming_lng, ` +
      `needs_city, near_school, first_run_id, last_seen_run_id, last_seen_at, updated_at) VALUES (` +
      `${lit(id)}, 'NODE', ${osmId}, 3, now(), 'ES', ${lat}, ${lng}, ${lit(JSON.stringify(tags))}::jsonb, ` +
      `'LINKED', 'CREATED', ARRAY['name','type','city','position','website'], ${lit(spotId)}, NULL, ` +
      `'${options.change ?? 'NONE'}', ${incoming}, ${options.change === 'CHANGED' ? 4 : 'NULL'}, ` +
      `${options.change === 'CHANGED' ? lat : 'NULL'}, ${options.change === 'CHANGED' ? lng : 'NULL'}, ` +
      `${options.needsCity ? 'true' : 'false'}, ${options.nearSchool ? 'true' : 'false'}, ` +
      `${lit(run)}, ${lit(run)}, now(), now())`,
  );
  return { id, spotId, slug, name: options.name, osmId };
}

/**
 * A finished real run of Spain (not a dry run, `DONE`, finished now), so that the API refuses a
 * real run of Spain for the next 24 hours: the specs of the queue never queue a real import. The
 * run's id is returned for `removeRun`.
 */
export function seedFinishedRun(countryCode = 'ES'): string {
  const id = randomUUID();
  sql(
    `INSERT INTO cruising_osm_import_runs (id, country_code, dry_run, status, queued_at, started_at, finished_at, summary) VALUES (` +
      `${lit(id)}, ${lit(countryCode)}, false, 'DONE', now(), now(), now(), ${lit(JSON.stringify({ options: {}, counts: { created: 0, duplicates: 0, flagged: 0 } }))}::jsonb)`,
  );
  return id;
}

/** Removes a run `seedFinishedRun` made. */
export function removeRun(id: string) {
  sql(`DELETE FROM cruising_osm_import_runs WHERE id = ${lit(id)}`);
}

/** Removes the venue rows and their spots (and what hangs from them). */
export function removeVenues(venues: readonly SeededVenue[]) {
  if (venues.length === 0) return;
  const ids = venues.map((venue) => lit(venue.id)).join(',');
  const spots = venues.map((venue) => lit(venue.spotId)).join(',');
  sql(`DELETE FROM cruising_osm_venues WHERE id IN (${ids})`);
  sql(`DELETE FROM cruising_spots WHERE id IN (${spots})`);
}

/** How many venue rows the database holds. */
export const venueCount = () => Number(sql('SELECT count(*) FROM cruising_osm_venues'));
