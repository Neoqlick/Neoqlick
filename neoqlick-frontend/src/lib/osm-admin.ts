/**
 * The team's side of the OpenStreetMap import: what the queue's filters are, how a row's flags and
 * the incoming-versus-current differences are read, how a bulk selection is checked and which
 * words an API refusal gets. Pure: no server or browser code, so a test can read it.
 */
import { isApiError } from '@/lib/api/errors';

/** The countries the API has an extract for (the Spanish-speaking ones of the places list and some more). */
export const OSM_COUNTRIES = [
  'ES',
  'MX',
  'AR',
  'CO',
  'CL',
  'PE',
  'VE',
  'EC',
  'BO',
  'PY',
  'UY',
  'GT',
  'CU',
  'HN',
  'SV',
  'NI',
  'CR',
  'PA',
  'BE',
  'CH',
  'AT',
  'IT',
  'PT',
  'NL',
  'GB',
] as const;
export type OsmCountry = (typeof OSM_COUNTRIES)[number];

/** Most rows one bulk action takes (the API refuses more). */
export const OSM_BULK_MAX = 50;
/** Shortest reason the API takes to reject. */
export const OSM_REASON_MIN = 5;
export const OSM_REASON_MAX = 500;

export const QUEUE_STATES = ['PENDING', 'DUPLICATE', 'LINKED', 'SKIPPED'] as const;
export const QUEUE_CHANGES = ['FLAGGED', 'CHANGED', 'GONE', 'NO_LONGER_QUALIFIES'] as const;
export const QUEUE_KINDS = ['SAUNA', 'BAR_CLUB', 'CINEMA'] as const;
export type QueueState = (typeof QUEUE_STATES)[number];
export type QueueChange = (typeof QUEUE_CHANGES)[number];
export type QueueKind = (typeof QUEUE_KINDS)[number];

export type QueueFilter = {
  country?: OsmCountry;
  state?: QueueState;
  change?: QueueChange;
  kind?: QueueKind;
  needsCity?: boolean;
  page: number;
};

const oneOf = <T extends string>(list: readonly T[], value: string | undefined): T | undefined =>
  list.find((item) => item === value);

/** The queue's filter from the page's address; anything it does not know is left out. */
export function parseQueueFilter(query: Record<string, string | undefined>): QueueFilter {
  const page = Number.parseInt(query.page ?? '1', 10);
  return {
    country: oneOf(OSM_COUNTRIES, query.country?.toUpperCase()),
    state: oneOf(QUEUE_STATES, query.state),
    change: oneOf(QUEUE_CHANGES, query.change),
    kind: oneOf(QUEUE_KINDS, query.kind),
    needsCity: query.needsCity === 'true' ? true : undefined,
    page: Number.isFinite(page) && page > 0 ? page : 1,
  };
}

/** The filter as the page's own address query (no empty values, page 1 left out). */
export function queueQuery(filter: QueueFilter): Record<string, string> {
  const query: Record<string, string> = {};
  if (filter.country) query.country = filter.country;
  if (filter.state) query.state = filter.state;
  if (filter.change) query.change = filter.change;
  if (filter.kind) query.kind = filter.kind;
  if (filter.needsCity) query.needsCity = 'true';
  if (filter.page > 1) query.page = String(filter.page);
  return query;
}

/** A filter's own address: `/admin/cruising/osm?view=queue&…`. */
export function queueHref(filter: QueueFilter): string {
  const params = new URLSearchParams({ view: 'queue', ...queueQuery(filter) });
  return `/admin/cruising/osm?${params.toString()}`;
}

/** The flags a row carries, most serious first, as keys of the page's words. */
export type RowFlag = 'nearSchool' | 'needsCity' | 'possibleDuplicate' | 'changed' | 'nearOthers';

export type RowFlags = {
  possibleDuplicate: boolean;
  needsCity: boolean;
  nearSchool: boolean;
  changed: boolean;
  nearOthers: number;
};

export function activeFlags(flags: RowFlags): RowFlag[] {
  const list: RowFlag[] = [];
  if (flags.nearSchool) list.push('nearSchool');
  if (flags.needsCity) list.push('needsCity');
  if (flags.possibleDuplicate) list.push('possibleDuplicate');
  if (flags.changed) list.push('changed');
  if (flags.nearOthers > 0) list.push('nearOthers');
  return list;
}

/** What bulk approval and rejection refuse (the API's reasons, plus this page's own for `nearOthers`: none). */
export const BULK_REFUSALS = [
  'FLAGGED',
  'NEEDS_CITY',
  'NEAR_SCHOOL',
  'DUPLICATE',
  'CHANGED',
  'NOT_PENDING',
] as const;
export type BulkRefusal = (typeof BULK_REFUSALS)[number];

/** A refusal reason as one the page has words for; anything else reads as `FLAGGED`. */
export function refusalKey(reason: string): BulkRefusal {
  return BULK_REFUSALS.find((each) => each === reason) ?? 'FLAGGED';
}

export type BulkAction = 'approve' | 'reject' | 'keep';
const BULK_ACTIONS: readonly BulkAction[] = ['approve', 'reject', 'keep'];

export type BulkRequest =
  | { ok: true; action: BulkAction; ids: string[]; reason?: string }
  | { ok: false; error: 'action' | 'none' | 'tooMany' | 'reason' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A bulk request from the queue's form: the action, the ticked rows (at most 50, each once, each an
 * id) and, to reject, a reason. The API checks the same; the page says so before it asks.
 */
export function parseBulk(formData: FormData): BulkRequest {
  const action = oneOf(BULK_ACTIONS, String(formData.get('action') ?? ''));
  if (!action) return { ok: false, error: 'action' };
  const ids = [
    ...new Set(
      formData
        .getAll('ids')
        .filter((value): value is string => typeof value === 'string' && UUID.test(value)),
    ),
  ];
  if (ids.length === 0) return { ok: false, error: 'none' };
  if (ids.length > OSM_BULK_MAX) return { ok: false, error: 'tooMany' };
  if (action === 'reject') {
    const reason = String(formData.get('reason') ?? '').trim();
    if ([...reason].length < OSM_REASON_MIN || [...reason].length > OSM_REASON_MAX) {
      return { ok: false, error: 'reason' };
    }
    return { ok: true, action, ids, reason };
  }
  return { ok: true, action, ids };
}

// ---- The incoming OpenStreetMap values against the spot's own ------------------------------------

export const APPLY_FIELDS = [
  'name',
  'type',
  'city',
  'position',
  'hours',
  'website',
  'tags',
] as const;
export type ApplyField = (typeof APPLY_FIELDS)[number];

/** The fields ticked in a form, in the API's order and each once; others are dropped. */
export function parseApplyFields(values: readonly FormDataEntryValue[]): ApplyField[] {
  return APPLY_FIELDS.filter((field) => values.includes(field));
}

type Tags = Record<string, unknown> | null | undefined;
const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;

/** The kind of spot an OpenStreetMap element's tags make, as the API maps them; null when none. */
export function kindOfTags(tags: Tags): QueueKind | null {
  if (!tags) return null;
  if (tags.leisure === 'sauna') return 'SAUNA';
  if (tags.amenity === 'bar' || tags.amenity === 'pub' || tags.amenity === 'nightclub') {
    return 'BAR_CLUB';
  }
  if (tags.amenity === 'cinema') return 'CINEMA';
  return null;
}

/** The city OpenStreetMap's tags name. */
export function cityOfTags(tags: Tags): string | null {
  return text(tags?.['addr:city']) ?? text(tags?._city);
}

/** The metres between two points (haversine). */
export function metersBetween(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const rad = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * 6_371_000 * Math.asin(Math.sqrt(h)));
}

export type DiffRow = {
  field: ApplyField;
  current: string | null;
  incoming: string | null;
  /** The two are not the same: the field can be taken. */
  differs: boolean;
};

type DiffInput = {
  spot: {
    name: string;
    type: string;
    city: string;
    lat: number;
    lng: number;
    openingHours: string | null;
    tags: readonly string[];
  } | null;
  website: string | null;
  incomingTags: Tags;
  incomingLat: number | null;
  incomingLng: number | null;
};

const coordinates = (lat: number, lng: number) => `${lat.toFixed(5)}, ${lng.toFixed(5)}`;

/**
 * The seven fields of a flagged change, the spot's own value beside what OpenStreetMap now says.
 * Empty when the row has nothing incoming (a venue that is gone) or no spot to compare with.
 */
export function incomingDiff(row: DiffInput): DiffRow[] {
  if (!row.incomingTags || !row.spot) return [];
  const tags = row.incomingTags;
  const spot = row.spot;
  const row_ = (field: ApplyField, current: string | null, incoming: string | null): DiffRow => ({
    field,
    current,
    incoming,
    differs: (current ?? '') !== (incoming ?? ''),
  });
  const moved =
    row.incomingLat !== null && row.incomingLng !== null
      ? {
          text: coordinates(row.incomingLat, row.incomingLng),
          meters: metersBetween(spot, { lat: row.incomingLat, lng: row.incomingLng }),
        }
      : null;
  return [
    row_('name', spot.name, text(tags.name)),
    row_('type', spot.type, kindOfTags(tags)),
    row_('city', spot.city, cityOfTags(tags)),
    row_('position', coordinates(spot.lat, spot.lng), moved?.text ?? null),
    row_('hours', spot.openingHours, text(tags.opening_hours)),
    row_('website', row.website, text(tags.website)),
    row_(
      'tags',
      spot.tags.includes('ACCESSIBLE') ? 'ACCESSIBLE' : null,
      tags.wheelchair === 'yes' ? 'ACCESSIBLE' : null,
    ),
  ];
}

/** How far the incoming position is from the spot's (null when none came with the change). */
export function incomingMove(
  row: Pick<DiffInput, 'spot' | 'incomingLat' | 'incomingLng'>,
): number | null {
  if (!row.spot || row.incomingLat === null || row.incomingLng === null) return null;
  return metersBetween(row.spot, { lat: row.incomingLat, lng: row.incomingLng });
}

// ---- Words for the API's refusals -----------------------------------------------------------------

/** Keys of `AdminCruisingOsm.errors`. */
export type OsmErrorKey =
  | 'runBusy'
  | 'runTooSoon'
  | 'noExtract'
  | 'dryRunShrink'
  | 'osmiumMissing'
  | 'notDuplicate'
  | 'spotRemoved'
  | 'spotLinked'
  | 'noChange'
  | 'cityMissing'
  | 'descriptionNeeded'
  | 'tooMany'
  | 'reasonNeeded'
  | 'notFound'
  | 'busy'
  | 'unavailable';

/**
 * The plain words for an API refusal of the import's routes, or null for a failure that has none
 * (the page then shows its generic message). Codes are the API's own; a 400 is told from its field.
 */
export function osmErrorKey(error: unknown): OsmErrorKey | null {
  if (!isApiError(error)) return null;
  switch (error.code) {
    case 'OSM_RUN_BUSY':
      return 'runBusy';
    case 'OSM_RUN_TOO_SOON':
      return 'runTooSoon';
    case 'OSM_NOT_DUPLICATE':
      return 'notDuplicate';
    case 'SPOT_REMOVED':
      return 'spotRemoved';
    case 'OSM_SPOT_LINKED':
      return 'spotLinked';
    case 'OSM_NO_CHANGE':
      return 'noChange';
    default:
      break;
  }
  if (error.status === 404) return 'notFound';
  if (error.status === 429) return 'busy';
  if (error.status === 503)
    return error.detail?.includes('osmium') ? 'osmiumMissing' : 'unavailable';
  if (error.status === 409 && /city is still missing/i.test(error.detail ?? '')) {
    return 'cityMissing';
  }
  if (error.status === 400) {
    if (/description is required/i.test(error.detail ?? '')) return 'descriptionNeeded';
    if (error.fieldErrors.acceptShrink !== undefined) return 'dryRunShrink';
    if (error.fieldErrors.countryCode !== undefined || /extract/i.test(error.detail ?? '')) {
      return 'noExtract';
    }
    if (error.fieldErrors.ids !== undefined) return 'tooMany';
    if (error.fieldErrors.reason !== undefined) return 'reasonNeeded';
  }
  return null;
}

// ---- Runs ------------------------------------------------------------------------------------------

/** A country is fetched for a real run at most once in this long (counted from its last real run). */
export const OSM_RERUN_WAIT_MS = 24 * 60 * 60 * 1000;

type RunLike = {
  countryCode: string;
  dryRun: boolean;
  status: string;
  queuedAt: string;
  finishedAt: string | null;
};

export type CountryRow<R extends RunLike> = {
  code: OsmCountry;
  /** The newest run of any kind, or null. */
  last: R | null;
  /** The newest real run that ended `DONE` or `UNCHANGED`: the one the 24-hour wait counts from. */
  lastReal: R | null;
  /** When a real run is allowed again (without `force`), or null when it is allowed now. */
  waitUntil: Date | null;
};

const stamp = (run: RunLike): number => Date.parse(run.finishedAt ?? run.queuedAt);

/** One row for each country that has an extract: its latest runs and when it may run again. */
export function countryRows<R extends RunLike>(runs: readonly R[], now: Date): CountryRow<R>[] {
  return OSM_COUNTRIES.map((code) => {
    const own = runs.filter((run) => run.countryCode === code);
    const newest = (list: R[]) => list.toSorted((a, b) => stamp(b) - stamp(a))[0] ?? null;
    const lastReal = newest(
      own.filter((run) => !run.dryRun && (run.status === 'DONE' || run.status === 'UNCHANGED')),
    );
    const until = lastReal ? stamp(lastReal) + OSM_RERUN_WAIT_MS : 0;
    return {
      code,
      last: newest(own),
      lastReal,
      waitUntil: until > now.getTime() ? new Date(until) : null,
    };
  });
}

export type CandidatePreview = {
  name: string;
  kind: string;
  city: string | null;
  outcome: 'create' | 'duplicate';
  distanceToDuplicate: number | null;
};

/** A dry run's candidate as the page shows it; null for anything that is not one. */
export function readCandidate(value: unknown): CandidatePreview | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  if (typeof row.name !== 'string' || typeof row.kind !== 'string') return null;
  if (row.outcome !== 'create' && row.outcome !== 'duplicate') return null;
  return {
    name: row.name,
    kind: row.kind,
    city: typeof row.city === 'string' ? row.city : null,
    outcome: row.outcome,
    distanceToDuplicate:
      typeof row.distanceToDuplicate === 'number' ? row.distanceToDuplicate : null,
  };
}

/** The line that says how many rows are ticked, or how many to untick when there are too many. */
export function selectionText(
  count: number,
  max: number,
  template: string,
  overTemplate: string,
): string {
  const fill = (text: string, values: Record<string, number>) =>
    text.replace(/\{(\w+)\}/g, (whole, key: string) => String(values[key] ?? whole));
  return count > max
    ? fill(overTemplate, { count, max, extra: count - max })
    : fill(template, { count, max });
}

// ---- The edit form: only what changed ---------------------------------------------------------------

/** The fields of the edit form, as the page shows them (the hidden `shown` field holds them). */
export const EDIT_FIELDS = [
  'name',
  'type',
  'lat',
  'lng',
  'city',
  'description',
  'openingHours',
  'tags',
] as const;
export type EditField = (typeof EDIT_FIELDS)[number];

/** The shown values as JSON, for the hidden field (tags one per line, as the form reads them). */
export function shownJson(shown: Record<EditField, string>): string {
  return JSON.stringify(shown);
}

/** The shown values read back; null when the field is missing or is not what the page wrote. */
export function readShown(value: FormDataEntryValue | null): Record<EditField, string> | null {
  if (typeof value !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object') return null;
    const row = parsed as Record<string, unknown>;
    const out = {} as Record<EditField, string>;
    for (const field of EDIT_FIELDS) {
      if (typeof row[field] !== 'string') return null;
      out[field] = row[field];
    }
    return out;
  } catch {
    return null;
  }
}

/** A value as the form and the page can both write it: no outer spaces, `\n` for every line break. */
const normalized = (value: string): string => value.replaceAll('\r\n', '\n').trim();

const sameTags = (a: string, b: string) =>
  [...new Set(normalized(a).split('\n').map(normalized).filter(Boolean))].toSorted().join() ===
  [...new Set(normalized(b).split('\n').map(normalized).filter(Boolean))].toSorted().join();

/**
 * The fields whose value in the form is the one the page showed (so they are not sent). Both sides
 * are read the same way: browsers send a textarea's line breaks as CRLF and the stored text may
 * carry outer spaces, neither of which is a change.
 */
export function unchangedFields(
  values: Record<string, string>,
  shown: Record<EditField, string>,
): Set<string> {
  const same = new Set<string>();
  for (const field of EDIT_FIELDS) {
    const now = values[field] ?? '';
    if (
      field === 'tags' ? sameTags(now, shown.tags) : normalized(now) === normalized(shown[field])
    ) {
      same.add(field);
    }
  }
  return same;
}

/** The description was shown with text and the form now sends it empty. */
export const emptiedDescription = (
  values: Record<string, string>,
  shown: Record<EditField, string>,
): boolean => normalized(shown.description) !== '' && normalized(values.description ?? '') === '';

/** The fields the page showed with a value that the form now sends empty, among those a spot needs. */
export const REQUIRED_EDIT_FIELDS = ['name', 'type', 'lat', 'lng', 'city'] as const;
export function emptiedRequired(
  values: Record<string, string>,
  shown: Record<EditField, string>,
): string[] {
  return REQUIRED_EDIT_FIELDS.filter(
    (field) => normalized(shown[field]) !== '' && normalized(values[field] ?? '') === '',
  );
}

/** Whether an address segment is a UUID, before it is sent to the API or used in a path. */
export const isUuid = (value: string): boolean => UUID.test(value);
