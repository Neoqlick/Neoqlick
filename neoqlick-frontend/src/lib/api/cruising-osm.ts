import 'server-only';
import type { OsmCountry, QueueFilter, RowFlags, ApplyField } from '@/lib/osm-admin';
import type { CruisingSpotStatus, CruisingSpotType } from '@/lib/cruising';
import { apiFetch } from './client';
import type { Paginated } from './types';

/** The team's OpenStreetMap import: runs, the review queue and its decisions (admin routes). */

export type OsmRunStatus = 'QUEUED' | 'RUNNING' | 'DONE' | 'UNCHANGED' | 'FAILED';

export type OsmRunCounts = {
  read: number;
  kept: number;
  created: number;
  duplicates: number;
  updated: number;
  flagged: number;
  skippedKind: number;
  skippedPrivate: number;
  skippedName: number;
  skippedRemoved: number;
  skippedHours: number;
};

export type OsmRunSummary = {
  options?: { force: boolean; acceptShrink: boolean };
  files?: { path: string; extractAt: string | null; qualifying: number }[];
  counts?: OsmRunCounts;
  /** A dry run's first candidates: the API's shape is free-form, so every value is read as unknown. */
  candidates?: Record<string, unknown>[];
  acceptedShrink?: boolean;
};

export type OsmRun = {
  id: string;
  countryCode: string;
  dryRun: boolean;
  status: OsmRunStatus;
  startedById: string | null;
  queuedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  extractAt: string | null;
  summary: OsmRunSummary | null;
  /** A short code (DOWNLOAD, TIMEOUT, BAD_FILE, OSMIUM, DISK, SHRUNK, RESTART, INTERNAL). */
  error: string | null;
};

export type OsmVenueState = 'LINKED' | 'DUPLICATE' | 'SKIPPED';
export type OsmVenueChange = 'NONE' | 'CHANGED' | 'GONE' | 'NO_LONGER_QUALIFIES';

export type OsmVenueSpot = {
  id: string;
  slug: string;
  status: CruisingSpotStatus;
  name: string;
  type: CruisingSpotType;
  city: string;
  lat: number;
  lng: number;
  description: string;
  openingHours: string | null;
  tags: string[];
};

export type OsmVenue = {
  id: string;
  osmType: 'NODE' | 'WAY' | 'RELATION';
  osmId: string;
  osmUrl: string;
  osmVersion: number;
  osmEditedAt: string;
  countryCode: string;
  state: OsmVenueState;
  origin: 'CREATED' | 'MERGED';
  change: OsmVenueChange;
  lat: number;
  lng: number;
  tags: Record<string, unknown>;
  incomingTags: Record<string, unknown> | null;
  incomingVersion: number | null;
  incomingLat: number | null;
  incomingLng: number | null;
  website: string | null;
  websiteHidden: boolean;
  flags: RowFlags;
  spot: OsmVenueSpot | null;
  duplicateOf: {
    id: string;
    slug: string;
    name: string;
    type: CruisingSpotType;
    status: CruisingSpotStatus;
    lat: number;
    lng: number;
    distanceMeters: number | null;
  } | null;
  decidedAt: string | null;
  lastSeenAt: string;
};

export type OsmVenueDetail = OsmVenue & {
  /** The spots within 75 m. */
  nearbySpots: {
    id: string;
    slug: string;
    name: string;
    type: CruisingSpotType;
    status: CruisingSpotStatus;
    lat: number;
    lng: number;
    distanceMeters: number;
  }[];
};

export type OsmBulkResult = { done: string[]; refused: { id: string; reason: string }[] };

const BASE = '/admin/cruising/osm';

export function listOsmRuns(page = 1, pageSize = 20) {
  return apiFetch<Paginated<OsmRun>>(`${BASE}/runs`, {
    auth: 'required',
    query: { page, pageSize },
  });
}

export function getOsmRun(id: string) {
  return apiFetch<OsmRun>(`${BASE}/runs/${encodeURIComponent(id)}`, { auth: 'required' });
}

export function startOsmRun(input: {
  countryCode: OsmCountry;
  dryRun: boolean;
  force: boolean;
  acceptShrink: boolean;
}) {
  return apiFetch<{ runId: string }>(`${BASE}/runs`, {
    method: 'POST',
    body: input,
    auth: 'required',
  });
}

export function listOsmVenues(filter: QueueFilter) {
  return apiFetch<Paginated<OsmVenue>>(`${BASE}/venues`, {
    auth: 'required',
    query: {
      country: filter.country,
      state: filter.state,
      change: filter.change,
      kind: filter.kind,
      needsCity: filter.needsCity ? 'true' : undefined,
      page: filter.page,
    },
  });
}

export function getOsmVenue(id: string) {
  return apiFetch<OsmVenueDetail>(`${BASE}/venues/${encodeURIComponent(id)}`, {
    auth: 'required',
  });
}

export function resolveOsmVenue(id: string, action: 'merge' | 'skip' | 'create') {
  return apiFetch<OsmVenueDetail>(`${BASE}/venues/${encodeURIComponent(id)}/resolve`, {
    method: 'POST',
    body: { action },
    auth: 'required',
  });
}

export function applyOsmVenue(id: string, fields: ApplyField[]) {
  return apiFetch<OsmVenueDetail>(`${BASE}/venues/${encodeURIComponent(id)}/apply`, {
    method: 'POST',
    body: { fields },
    auth: 'required',
  });
}

export function keepOsmVenue(id: string) {
  return apiFetch<OsmVenueDetail>(`${BASE}/venues/${encodeURIComponent(id)}/keep`, {
    method: 'POST',
    auth: 'required',
  });
}

export function bulkOsmVenues(input: {
  action: 'approve' | 'reject' | 'keep';
  ids: string[];
  reason?: string;
}) {
  return apiFetch<OsmBulkResult>(`${BASE}/venues/bulk`, {
    method: 'POST',
    body: input,
    auth: 'required',
  });
}

/** The team's correction of an imported spot: any field of the spot's form, a description that may be empty, and `website: null`, which hides the venue's website. */
export function editOsmSpot(
  spotId: string,
  input: Record<string, string | number | string[] | null>,
) {
  return apiFetch<void>(`/admin/cruising/spots/${encodeURIComponent(spotId)}`, {
    method: 'PATCH',
    body: input,
    auth: 'required',
  });
}
