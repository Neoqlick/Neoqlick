/**
 * Pure rules of the OpenStreetMap import: which elements count, what is kept from them, how a
 * venue is matched with a spot and what an update may change by itself. No I/O.
 */
import { createHash } from 'node:crypto';
import { domainToUnicode } from 'node:url';
import { sharesContact } from '../../swipe/swipe-chat-guard.js';
import { distanceMeters, roundCoordinate, type GeoPoint } from '../cruising.rules.js';
import { SPOT_TAGS, type SpotTag } from '../cruising-insights.rules.js';
import {
  OSM_ALLOWED_TAGS,
  OSM_AUTO_MOVE_METERS,
  OSM_CITY_RADIUS_METERS,
  OSM_HOURS_MAX,
  OSM_LIFECYCLE_PREFIXES,
  OSM_MATCH_METERS,
  OSM_MAX_EXTRACT_BYTES,
  OSM_NAME_SIMILARITY,
  OSM_NEAR_SCHOOL_METERS,
  OSM_RESIDENTIAL_BUILDINGS,
  OSM_SHRINK_RATIO,
  OSM_SOCIAL_HOSTS,
  OSM_TAG_MAX,
  OSM_WEBSITE_MAX,
} from './osm.constants.js';

export type OsmElementType = 'NODE' | 'WAY' | 'RELATION';
export type OsmSpotKind = 'SAUNA' | 'BAR_CLUB' | 'CINEMA';

export interface OsmBox {
  minLat: number;
  minLng: number;
  maxLat: number;
  maxLng: number;
}

/** One element of the filtered extract. */
export interface OsmElement {
  type: OsmElementType;
  id: bigint;
  version: number;
  editedAt: Date;
  /** The point, or the centre of the bounding box of a way or a relation. */
  lat: number;
  lng: number;
  box: OsmBox;
  tags: Readonly<Record<string, string>>;
}

export function osmKey(type: OsmElementType, id: bigint | string): string {
  return `${type}:${id}`;
}

/** `https://www.openstreetmap.org/<type>/<id>`. */
export function osmUrl(type: OsmElementType, id: bigint | string): string {
  return `https://www.openstreetmap.org/${type.toLowerCase()}/${id}`;
}

// ---- Text ---------------------------------------------------------------------------------------

/** Control characters and the bidirectional overrides and isolates. */
const UNWANTED_CHARACTERS = /[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;

/** `value` without control or bidirectional characters, whitespace collapsed and trimmed. */
export function cleanText(value: string): string {
  return value.replace(UNWANTED_CHARACTERS, ' ').replace(/\s+/g, ' ').trim();
}

/** `text` cut to `max` characters at a word (a hard cut when there is no space far enough in). */
export function cutAtWord(text: string, max: number): string {
  const chars = [...text];
  if (chars.length <= max) return text;
  const head = chars.slice(0, max).join('');
  if (chars[max] === ' ') return head.trimEnd();
  const space = head.lastIndexOf(' ');
  return (space >= Math.floor(max / 2) ? head.slice(0, space) : head).trimEnd();
}

/** A venue's name as it is published: clean and at most 80 characters; null when nothing is left. */
export function cleanVenueName(raw: string | undefined): string | null {
  if (!raw) return null;
  const name = cutAtWord(cleanText(raw), 80);
  return [...name].length >= 2 ? name : null;
}

// ---- Opening hours ------------------------------------------------------------------------------

const HOURS_WORDS = /\b(?:Mo|Tu|We|Th|Fr|Sa|Su|PH|off)\b/g;
const HOURS_REST = /^[0-9 :\-,;]*$/;

/**
 * OSM's opening hours as free text, kept only when they are short, share no contact and use only
 * the characters of hours (the day names, `PH`, `off`, digits, spaces and `: - , ;`). Null otherwise.
 */
export function checkOpeningHours(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const text = cleanText(raw);
  if (text === '' || text.length > OSM_HOURS_MAX) return null;
  if (sharesContact(text)) return null;
  if (!HOURS_REST.test(text.replace(HOURS_WORDS, ''))) return null;
  return text;
}

// ---- Website ------------------------------------------------------------------------------------

const LABEL_SCRIPTS: readonly [string, RegExp][] = [
  ['latin', /\p{Script=Latin}/u],
  ['cyrillic', /\p{Script=Cyrillic}/u],
  ['greek', /\p{Script=Greek}/u],
  ['armenian', /\p{Script=Armenian}/u],
  ['hebrew', /\p{Script=Hebrew}/u],
  ['arabic', /\p{Script=Arabic}/u],
  ['cjk', /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u],
  ['hangul', /\p{Script=Hangul}/u],
  ['thai', /\p{Script=Thai}/u],
  ['devanagari', /\p{Script=Devanagari}/u],
];

/** A label with letters of two different scripts (a look-alike of a known name). */
export function mixesScripts(label: string): boolean {
  let found = 0;
  for (const [, pattern] of LABEL_SCRIPTS) {
    if (pattern.test(label)) found += 1;
  }
  return found > 1;
}

function isSocialHost(host: string): boolean {
  return OSM_SOCIAL_HOSTS.some((social) => host === social || host.endsWith(`.${social}`));
}

/**
 * A venue's website: an `http` or `https` URL with a host name (not an address), without
 * credentials, at most 300 characters. A host of mixed scripts or of a social network is refused.
 * Returns the URL as it is shown and linked (an internationalised host in punycode), or null.
 */
export function checkWebsite(raw: string | undefined): { url: string; host: string } | null {
  if (raw === undefined) return null;
  const text = cleanText(raw);
  if (text === '' || text.length > OSM_WEBSITE_MAX) return null;
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username !== '' || parsed.password !== '') return null;
  const host = parsed.hostname.toLowerCase();
  // Addresses: IPv6 in brackets, IPv4 as the URL parser writes it, and a host with no dot.
  if (host.startsWith('[') || /^\d+(?:\.\d+){3}$/.test(host) || !host.includes('.')) return null;
  if (/^[\d.]+$/.test(host)) return null;
  if (domainToUnicode(host).split('.').some(mixesScripts)) return null;
  if (isSocialHost(host)) return null;
  const url = parsed.href;
  if (url.length > OSM_WEBSITE_MAX) return null;
  return { url, host };
}

// ---- Tags ---------------------------------------------------------------------------------------

/** The allow-listed tags, each value clean and at most 300 characters. Nothing else is kept. */
export function allowedTags(tags: Readonly<Record<string, string>>): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const key of OSM_ALLOWED_TAGS) {
    const value = tags[key];
    if (typeof value !== 'string') continue;
    const clean = cleanText(value).slice(0, OSM_TAG_MAX);
    if (clean !== '') kept[key] = clean;
  }
  return kept;
}

function lower(value: string | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

/** `lgbtq=primary` or `only`, or the legacy `gay=yes`, `only` or `primary`: nothing else counts. */
export function qualifiesAsGayVenue(tags: Readonly<Record<string, string>>): boolean {
  const lgbtq = lower(tags['lgbtq']);
  if (lgbtq === 'primary' || lgbtq === 'only') return true;
  const gay = lower(tags['gay']);
  return gay === 'yes' || gay === 'only' || gay === 'primary';
}

/** The spot type and tags the element's own tags give, or null for anything else. */
export function venueKind(
  tags: Readonly<Record<string, string>>,
): { type: OsmSpotKind; spotTags: SpotTag[] } | null {
  if (lower(tags['leisure']) === 'sauna') return { type: 'SAUNA', spotTags: ['INDOOR'] };
  const amenity = lower(tags['amenity']);
  if (amenity === 'bar' || amenity === 'pub') return { type: 'BAR_CLUB', spotTags: ['INDOOR'] };
  if (amenity === 'nightclub') return { type: 'BAR_CLUB', spotTags: ['INDOOR', 'NIGHT'] };
  if (amenity === 'cinema') return { type: 'CINEMA', spotTags: ['INDOOR'] };
  return null;
}

/** A tag key's lifecycle prefix, when it has one (`disused:amenity`). */
export function hasLifecyclePrefix(key: string): boolean {
  return OSM_LIFECYCLE_PREFIXES.some((prefix) => key.startsWith(`${prefix}:`));
}

/** Whether the element is a home or not open to the public. */
export function isPrivatePlace(tags: Readonly<Record<string, string>>): boolean {
  if (OSM_RESIDENTIAL_BUILDINGS.includes(lower(tags['building']))) return true;
  const access = lower(tags['access']);
  return access === 'private' || access === 'no';
}

export function sortSpotTags(tags: Iterable<SpotTag>): SpotTag[] {
  const set = new Set(tags);
  return SPOT_TAGS.filter((tag) => set.has(tag));
}

// ---- Geometry -----------------------------------------------------------------------------------

export function boxCentre(box: OsmBox): GeoPoint {
  return {
    lat: roundCoordinate((box.minLat + box.maxLat) / 2),
    lng: roundCoordinate((box.minLng + box.maxLng) / 2),
  };
}

/** Metres from `point` to the nearest point of `box` (0 inside it). */
export function distanceToBox(point: GeoPoint, box: OsmBox): number {
  const nearest = {
    lat: Math.min(Math.max(point.lat, box.minLat), box.maxLat),
    lng: Math.min(Math.max(point.lng, box.minLng), box.maxLng),
  };
  return distanceMeters(point, nearest);
}

/** Whether a school, kindergarten, childcare or playground is within 100 m of the point. */
export function isNearSchool(point: GeoPoint, boxes: readonly OsmBox[]): boolean {
  // 0.002 degrees of latitude is about 220 m: a cheap cut before the exact distance.
  const margin = 0.002;
  return boxes.some(
    (box) =>
      point.lat >= box.minLat - margin &&
      point.lat <= box.maxLat + margin &&
      distanceToBox(point, box) <= OSM_NEAR_SCHOOL_METERS,
  );
}

export interface OsmTown extends GeoPoint {
  name: string;
}

/** The nearest town of the extract within 15 km, or null. */
export function nearestTown(point: GeoPoint, towns: readonly OsmTown[]): string | null {
  let best: { name: string; meters: number } | null = null;
  for (const town of towns) {
    if (Math.abs(town.lat - point.lat) > 0.14) continue;
    const meters = distanceMeters(point, town);
    if (meters <= OSM_CITY_RADIUS_METERS && (!best || meters < best.meters)) {
      best = { name: town.name, meters };
    }
  }
  return best?.name ?? null;
}

// ---- Candidates ---------------------------------------------------------------------------------

export type SkipReason = 'notVenue' | 'skippedKind' | 'skippedPrivate' | 'skippedName';

/** What an element becomes: the fields of a spot and the tags kept. */
export interface OsmCandidate {
  type: OsmElementType;
  id: bigint;
  version: number;
  editedAt: Date;
  lat: number;
  lng: number;
  name: string;
  kind: OsmSpotKind;
  /** Without ACCESSIBLE: that is `accessible`. */
  spotTags: SpotTag[];
  accessible: boolean;
  /** Null: none found, the team types it (`needsCity`). */
  city: string | null;
  /** The text of `opening_hours` as OSM has it (cleaned), whether it passes the checks or not. */
  hoursRaw: string | null;
  /** The hours when they pass the checks. */
  openingHours: string | null;
  hoursRejected: boolean;
  /** The checked website. */
  website: string | null;
  /** What is stored in the row: the allow-listed tags, the checked website and the city used. */
  tags: Record<string, string>;
}

/** Key under which the row keeps the city it used (from `addr:city` or the nearest town). */
export const CITY_KEY = '_city';

export type Classified = { ok: true; candidate: OsmCandidate } | { ok: false; reason: SkipReason };

/** Applies the rules of kind, exclusion and mapping to one element. */
export function classify(element: OsmElement, towns: readonly OsmTown[]): Classified {
  const raw = element.tags;
  if (!qualifiesAsGayVenue(raw)) return { ok: false, reason: 'notVenue' };
  const kind = venueKind(raw);
  if (!kind) return { ok: false, reason: 'skippedKind' };
  if (isPrivatePlace(raw)) return { ok: false, reason: 'skippedPrivate' };
  const rawName = typeof raw['name'] === 'string' ? raw['name'] : undefined;
  if (rawName === undefined || cleanText(rawName) === '') {
    return { ok: false, reason: 'skippedPrivate' };
  }
  const name = cleanVenueName(rawName);
  if (name === null || sharesContact(name)) return { ok: false, reason: 'skippedName' };

  const stored = allowedTags(raw);
  stored['name'] = name;
  const accessible = lower(raw['wheelchair']) === 'yes';
  const hoursRaw = stored['opening_hours'] ?? null;
  const openingHours = checkOpeningHours(hoursRaw ?? undefined);
  const website =
    checkWebsite(raw['website'])?.url ?? checkWebsite(raw['contact:website'])?.url ?? null;
  delete stored['contact:website'];
  if (website) stored['website'] = website;
  else delete stored['website'];

  let city: string | null = null;
  const addrCity = stored['addr:city'] ? cleanVenueName(stored['addr:city']) : null;
  if (addrCity && !sharesContact(addrCity)) city = cutAtWord(addrCity, 80);
  const point = { lat: element.lat, lng: element.lng };
  city ??= nearestTown(point, towns);
  if (city) stored[CITY_KEY] = city;

  return {
    ok: true,
    candidate: {
      type: element.type,
      id: element.id,
      version: element.version,
      editedAt: element.editedAt,
      lat: element.lat,
      lng: element.lng,
      name,
      kind: kind.type,
      spotTags: kind.spotTags,
      accessible,
      city,
      hoursRaw,
      openingHours,
      hoursRejected: hoursRaw !== null && openingHours === null,
      website,
      tags: stored,
    },
  };
}

/** The spot's tags for a candidate (the kind's, and ACCESSIBLE when OSM says wheelchair=yes). */
export function candidateSpotTags(candidate: OsmCandidate): SpotTag[] {
  return sortSpotTags(
    candidate.accessible ? [...candidate.spotTags, 'ACCESSIBLE'] : candidate.spotTags,
  );
}

// ---- Matching -----------------------------------------------------------------------------------

/** A name for comparing: lower case, no accents, letters and digits only. */
export function nameKey(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

function pairs(key: string): Map<string, number> {
  const counts = new Map<string, number>();
  const chars = [...key];
  for (let i = 0; i < chars.length - 1; i += 1) {
    const pair = chars[i]! + chars[i + 1]!;
    counts.set(pair, (counts.get(pair) ?? 0) + 1);
  }
  return counts;
}

/** The Dice coefficient of the letter pairs of two names (0 to 1). */
export function diceCoefficient(a: string, b: string): number {
  const x = nameKey(a);
  const y = nameKey(b);
  if (x === '' || y === '') return 0;
  if (x === y) return 1;
  const left = pairs(x);
  const right = pairs(y);
  let total = 0;
  for (const count of left.values()) total += count;
  let other = 0;
  for (const count of right.values()) other += count;
  if (total + other === 0) return 0;
  let shared = 0;
  for (const [pair, count] of left) shared += Math.min(count, right.get(pair) ?? 0);
  return (2 * shared) / (total + other);
}

/** The same venue's name: equal, one containing the other, or a Dice coefficient of 0.6 or more. */
export function similarNames(a: string, b: string): boolean {
  const x = nameKey(a);
  const y = nameKey(b);
  if (x === '' || y === '') return false;
  if (x === y || x.includes(y) || y.includes(x)) return true;
  return diceCoefficient(a, b) >= OSM_NAME_SIMILARITY;
}

/** Different kinds never match, unless one of them is OTHER. */
export function compatibleTypes(a: string, b: string): boolean {
  return a === b || a === 'OTHER' || b === 'OTHER';
}

export interface MatchableSpot extends GeoPoint {
  id: string;
  type: string;
  name: string;
  status: string;
}

/**
 * The spots a candidate may be the same venue as: within 75 m, a similar name and a compatible
 * kind, nearest first.
 */
export function matchingSpots<T extends MatchableSpot>(
  candidate: { lat: number; lng: number; name: string; kind: string },
  spots: readonly T[],
): { spot: T; meters: number }[] {
  const found: { spot: T; meters: number }[] = [];
  for (const spot of spots) {
    if (!compatibleTypes(candidate.kind, spot.type)) continue;
    const meters = distanceMeters(candidate, spot);
    if (meters > OSM_MATCH_METERS) continue;
    if (!similarNames(candidate.name, spot.name)) continue;
    found.push({ spot, meters });
  }
  return found.toSorted((a, b) => a.meters - b.meters);
}

// ---- Fields, hash and updates -------------------------------------------------------------------

export type OsmField = 'name' | 'type' | 'city' | 'position' | 'hours' | 'website' | 'tags';
export const OSM_FIELDS: readonly OsmField[] = [
  'name',
  'type',
  'city',
  'position',
  'hours',
  'website',
  'tags',
];
/** What a created spot takes from OSM. */
export const CREATED_FIELDS: readonly OsmField[] = OSM_FIELDS;
/** What a merge fills (only when the spot's own field is empty). */
export const MERGED_FIELDS: readonly OsmField[] = ['hours', 'website', 'tags'];

/** The values of the OSM-owned fields, for a candidate or for a spot as it is now. */
export interface MappedFields {
  name: string;
  type: string;
  city: string;
  lat: number;
  lng: number;
  /** The hours that pass the checks. */
  hours: string | null;
  website: string | null;
  tags: SpotTag[];
}

export function candidateFields(candidate: OsmCandidate): MappedFields {
  return {
    name: candidate.name,
    type: candidate.kind,
    city: candidate.city ?? '',
    lat: candidate.lat,
    lng: candidate.lng,
    hours: candidate.openingHours,
    website: candidate.website,
    tags: candidateSpotTags(candidate),
  };
}

function valueOf(fields: MappedFields, field: OsmField, merged: boolean): unknown {
  switch (field) {
    case 'name':
      return fields.name;
    case 'type':
      return fields.type;
    case 'city':
      return fields.city;
    case 'position':
      return [fields.lat.toFixed(5), fields.lng.toFixed(5)];
    case 'hours':
      return fields.hours;
    case 'website':
      return fields.website;
    case 'tags':
      // A merge fills ACCESSIBLE only; a created spot owns all of its tags.
      return merged ? fields.tags.includes('ACCESSIBLE') : sortSpotTags(fields.tags);
  }
}

/** SHA-256 of the OSM-owned fields (`fields` only, in a fixed order). */
export function appliedHash(
  fields: MappedFields,
  osmFields: readonly OsmField[],
  merged: boolean,
): string {
  const chosen = OSM_FIELDS.filter((field) => osmFields.includes(field));
  const body = chosen.map((field) => [field, valueOf(fields, field, merged)]);
  return createHash('sha256').update(JSON.stringify(body)).digest('hex');
}

/**
 * The tags a LINKED row keeps when a newer version is only taken: the new tags with the website
 * the row already had (or none). The website goes public by itself, so a later version's website
 * is never taken without the team's choice.
 */
export function withAcceptedWebsite(
  old: unknown,
  incoming: Readonly<Record<string, string>>,
): Record<string, string> {
  const tags = { ...incoming };
  const website = (old as Record<string, unknown> | null)?.['website'];
  if (typeof website === 'string' && website !== '') tags['website'] = website;
  else delete tags['website'];
  return tags;
}

/** Free bytes a download needs: its size, or the largest size allowed when the server hid it. */
export function requiredDownloadBytes(contentLength: number | null): number {
  return contentLength ?? OSM_MAX_EXTRACT_BYTES;
}

/** The candidate a stored row's tags make (the row keeps its tags, city and position). */
export function candidateFromStored(
  tags: Readonly<Record<string, string>>,
  point: GeoPoint,
  base?: { type: OsmElementType; id: bigint; version: number; editedAt: Date },
): OsmCandidate | null {
  const classified = classify(
    {
      type: base?.type ?? 'NODE',
      id: base?.id ?? 0n,
      version: base?.version ?? 0,
      editedAt: base?.editedAt ?? new Date(0),
      lat: point.lat,
      lng: point.lng,
      box: { minLat: point.lat, maxLat: point.lat, minLng: point.lng, maxLng: point.lng },
      tags: { ...tags, ...(tags[CITY_KEY] ? { 'addr:city': tags[CITY_KEY] } : {}) },
    },
    [],
  );
  return classified.ok ? classified.candidate : null;
}

/** What a stored row says, in the shape of the fields. */
export function storedFields(
  tags: Readonly<Record<string, string>>,
  point: GeoPoint,
): { fields: MappedFields; hoursRaw: string | null } | null {
  const candidate = candidateFromStored(tags, point);
  return candidate ? { fields: candidateFields(candidate), hoursRaw: candidate.hoursRaw } : null;
}

export interface UpdateVenue {
  osmVersion: number;
  /** The stored tags, as of the last version taken or accepted. */
  tags: Readonly<Record<string, string>>;
  lat: number;
  lng: number;
  merged: boolean;
  osmFields: readonly OsmField[];
  /** The approved position (the creation position until then). */
  anchor: GeoPoint | null;
  appliedHash: string | null;
  change: 'NONE' | 'CHANGED' | 'GONE' | 'NO_LONGER_QUALIFIES';
  incomingVersion: number | null;
}

export interface UpdateSpot {
  status: string;
  /** The spot's current OSM-owned fields (the website is the row's). */
  fields: MappedFields;
}

export type UpdateDecision =
  /** Same version, or the flag for this version is already set: only the sighting moves. */
  | { action: 'seen' }
  /** A newer version with nothing to apply or flag (or a spot a run never touches): take it. */
  | { action: 'refresh' }
  | {
      action: 'update';
      /** Changes applied to the spot now. */
      applied: { position?: GeoPoint; accessible?: boolean };
      /** Fields left for the team, with the new values in the row's `incomingTags`. */
      flagged: OsmField[];
      /** The spot's OSM-owned fields after the applied changes. */
      next: MappedFields;
      /** The spot still hashed to what the import wrote before this change. */
      unedited: boolean;
    };

/** Spots in these states are never touched by a run (only the row's bookkeeping moves). */
export const UNTOUCHED_STATUSES: readonly string[] = ['REJECTED', 'HIDDEN', 'REMOVED'];

/** The fields on which two mappings differ, among `fields`. */
export function changedFields(
  before: MappedFields,
  beforeHoursRaw: string | null,
  after: OsmCandidate,
  fields: readonly OsmField[],
  merged = false,
): OsmField[] {
  const next = candidateFields(after);
  const same: Record<OsmField, boolean> = {
    name: before.name === next.name,
    type: before.type === next.type,
    city: before.city === next.city,
    position: before.lat === next.lat && before.lng === next.lng,
    hours: beforeHoursRaw === after.hoursRaw,
    website: before.website === next.website,
    // A merged spot owns ACCESSIBLE only.
    tags: merged
      ? before.tags.includes('ACCESSIBLE') === next.tags.includes('ACCESSIBLE')
      : sortSpotTags(before.tags).join() === next.tags.join(),
  };
  return fields.filter((field) => !same[field]);
}

/** Whether the OSM-owned fields of the spot still hash to what the import wrote. */
export function isUnedited(venue: UpdateVenue, spot: UpdateSpot): boolean {
  return (
    venue.appliedHash !== null &&
    appliedHash(spot.fields, venue.osmFields, venue.merged) === venue.appliedHash
  );
}

/** What a newer version of a known venue does (see "OSM import: updates" in the spec). */
export function decideUpdate(
  venue: UpdateVenue,
  spot: UpdateSpot | null,
  candidate: OsmCandidate,
): UpdateDecision {
  if (candidate.version <= venue.osmVersion) return { action: 'seen' };
  if (venue.change === 'CHANGED' && (venue.incomingVersion ?? 0) >= candidate.version) {
    return { action: 'seen' };
  }
  if (!spot || UNTOUCHED_STATUSES.includes(spot.status)) return { action: 'refresh' };

  const before = storedFields(venue.tags, { lat: venue.lat, lng: venue.lng });
  // The stored tags no longer classify (a rule changed): nothing to compare, the team decides.
  const changed = before
    ? changedFields(before.fields, before.hoursRaw, candidate, venue.osmFields, venue.merged)
    : [...venue.osmFields];
  if (changed.length === 0) return { action: 'refresh' };

  const applied: { position?: GeoPoint; accessible?: boolean } = {};
  const flagged: OsmField[] = [];
  const unedited = isUnedited(venue, spot);
  const next = { ...spot.fields };
  const target = candidateFields(candidate);
  for (const field of changed) {
    if (unedited && field === 'position') {
      const from = venue.anchor ?? { lat: venue.lat, lng: venue.lng };
      if (distanceMeters(from, candidate) <= OSM_AUTO_MOVE_METERS) {
        applied.position = { lat: candidate.lat, lng: candidate.lng };
        next.lat = candidate.lat;
        next.lng = candidate.lng;
        continue;
      }
    }
    if (unedited && field === 'tags' && before) {
      const was = new Set(before.fields.tags);
      const will = new Set(target.tags);
      const differing = SPOT_TAGS.filter((tag) => was.has(tag) !== will.has(tag));
      if (differing.length === 1 && differing[0] === 'ACCESSIBLE') {
        applied.accessible = will.has('ACCESSIBLE');
        next.tags = sortSpotTags(
          will.has('ACCESSIBLE')
            ? [...spot.fields.tags, 'ACCESSIBLE']
            : spot.fields.tags.filter((tag) => tag !== 'ACCESSIBLE'),
        );
        continue;
      }
    }
    flagged.push(field);
  }
  return { action: 'update', applied, flagged, next, unedited };
}

// ---- Runs ---------------------------------------------------------------------------------------

/** The last good run's qualifying count and this run's, per file: a file under 50% is a shrink. */
export function isShrunk(
  now: Readonly<Record<string, number>>,
  previous: Readonly<Record<string, number>> | null,
): boolean {
  if (!previous) return false;
  return Object.entries(now).some(([file, count]) => {
    const was = previous[file];
    return was !== undefined && was > 0 && count < was * OSM_SHRINK_RATIO;
  });
}

/** Whether the country's last DONE or UNCHANGED real run is too recent for a new one. */
export function runTooSoon(lastFinishedAt: Date | null, now: Date, waitMs: number): boolean {
  return lastFinishedAt !== null && now.getTime() - lastFinishedAt.getTime() < waitMs;
}

/**
 * The next address of a redirect, or an error code. Only `https`, and only the base host or a host
 * of the fixed mirror list; at most `maxHops` redirects.
 */
export function nextHop(
  current: URL,
  location: string,
  hops: number,
  baseHost: string,
  mirrors: readonly string[],
  maxHops: number,
): { url: URL } | { error: 'HOPS' | 'SCHEME' | 'HOST' | 'LOCATION' } {
  if (hops >= maxHops) return { error: 'HOPS' };
  let target: URL;
  try {
    target = new URL(location, current);
  } catch {
    return { error: 'LOCATION' };
  }
  if (target.protocol !== 'https:') return { error: 'SCHEME' };
  if (target.username !== '' || target.password !== '') return { error: 'HOST' };
  if (target.hostname !== baseHost && !mirrors.includes(target.hostname)) return { error: 'HOST' };
  return { url: target };
}
