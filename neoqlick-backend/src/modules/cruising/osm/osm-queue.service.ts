import {
  ConflictException,
  Injectable,
  NotFoundException,
  type HttpException,
} from '@nestjs/common';
import { paginate } from '../../../common/types/paginated.js';
import type { AuthUser } from '../../../common/types/auth-user.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { ActivityService } from '../../activity/activity.service.js';
import {
  boxAround,
  citySlugOf,
  distanceMeters,
  isUniqueViolation,
  spotSlugBase,
  uniqueSlug,
} from '../cruising.rules.js';
import { spotTimeZone } from '../cruising-insights.rules.js';
import { CruisingService } from '../cruising.service.js';
import { OSM_BULK_MAX, OSM_MATCH_METERS, OSM_PAGE_SIZE } from './osm.constants.js';
import {
  CREATED_FIELDS,
  appliedHash,
  candidateFields,
  candidateFromStored,
  candidateSpotTags,
  isUnedited,
  osmUrl,
  sortSpotTags,
  withAcceptedWebsite,
  type MappedFields,
  type OsmCandidate,
  type OsmField,
} from './osm.rules.js';
import { OsmRepository, type VenueTx, type VenueWithSpot } from './osm.repository.js';
import type { ApplyInput, BulkInput, ResolveInput, VenuesQuery } from './osm.schemas.js';
import { spotFields, updateVenueOf, websiteOfTags } from './osm-import.service.js';

type VenueRow = NonNullable<Awaited<ReturnType<OsmRepository['findVenue']>>>;

/** Reasons a bulk action refuses a row. */
export type BulkRefusal =
  'FLAGGED' | 'NEEDS_CITY' | 'NEAR_SCHOOL' | 'DUPLICATE' | 'CHANGED' | 'NOT_PENDING';

function conflict(detail: string, code: string): HttpException {
  return new ConflictException({ detail, code });
}

function point(row: { lat: unknown; lng: unknown }) {
  return { lat: Number(row.lat), lng: Number(row.lng) };
}

/** A row as the admin queue shows it. */
function rowView(row: VenueRow, near: number, meters: number | null) {
  const spot = row.spot;
  const website = row.websiteHidden ? null : websiteOfTags(row.tags);
  return {
    id: row.id,
    osmType: row.osmType,
    osmId: String(row.osmId),
    osmUrl: osmUrl(row.osmType, row.osmId),
    osmVersion: row.osmVersion,
    osmEditedAt: row.osmEditedAt.toISOString(),
    countryCode: row.countryCode,
    state: row.state,
    origin: row.origin,
    change: row.change,
    lat: Number(row.lat),
    lng: Number(row.lng),
    tags: row.tags,
    incomingTags: row.incomingTags,
    incomingVersion: row.incomingVersion,
    incomingLat: row.incomingLat === null ? null : Number(row.incomingLat),
    incomingLng: row.incomingLng === null ? null : Number(row.incomingLng),
    website,
    websiteHidden: row.websiteHidden,
    flags: {
      possibleDuplicate: row.state === 'DUPLICATE',
      needsCity: row.needsCity,
      nearSchool: row.nearSchool,
      changed: row.change !== 'NONE',
      nearOthers: near,
    },
    spot: spot
      ? {
          id: spot.id,
          slug: spot.slug,
          status: spot.status,
          name: spot.name,
          type: spot.type,
          city: spot.city,
          lat: Number(spot.lat),
          lng: Number(spot.lng),
          description: spot.description,
          openingHours: spot.openingHours,
          tags: spot.tags,
        }
      : null,
    duplicateOf: row.duplicateOf
      ? {
          id: row.duplicateOf.id,
          slug: row.duplicateOf.slug,
          name: row.duplicateOf.name,
          type: row.duplicateOf.type,
          status: row.duplicateOf.status,
          lat: Number(row.duplicateOf.lat),
          lng: Number(row.duplicateOf.lng),
          distanceMeters: meters === null ? null : Math.round(meters),
        }
      : null,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    lastSeenAt: row.lastSeenAt.toISOString(),
  };
}

/** The review queue of imported venues and the team's decisions on it. */
@Injectable()
export class OsmQueueService {
  constructor(
    private readonly repository: OsmRepository,
    private readonly activity: ActivityService,
    private readonly cruising: CruisingService,
  ) {}

  async list(query: VenuesQuery) {
    const { rows, total } = await this.repository.listVenues(
      {
        country: query.country,
        state: query.state,
        change: query.change,
        kind: query.kind,
        needsCity: query.needsCity,
      },
      (query.page - 1) * OSM_PAGE_SIZE,
      OSM_PAGE_SIZE,
    );
    const near = await this.repository.nearCounts(rows.map((row) => row.id));
    const items = rows.map((row) =>
      rowView(
        row,
        near.get(row.id) ?? 0,
        row.duplicateOf ? distanceMeters(point(row), point(row.duplicateOf)) : null,
      ),
    );
    return paginate(items, total, query.page, OSM_PAGE_SIZE);
  }

  async detail(id: string) {
    const row = await this.repository.findVenue(id);
    if (!row) throw new NotFoundException('Venue not found');
    const here = point(row);
    const spots = await this.repository.spotsInBox(boxAround(here, OSM_MATCH_METERS));
    const nearby = spots
      .map((spot) => ({ spot, meters: distanceMeters(here, spot) }))
      .filter((entry) => entry.meters <= OSM_MATCH_METERS)
      .toSorted((a, b) => a.meters - b.meters)
      .map(({ spot, meters }) => ({
        id: spot.id,
        slug: spot.slug,
        name: spot.name,
        type: spot.type,
        status: spot.status,
        lat: spot.lat,
        lng: spot.lng,
        distanceMeters: Math.round(meters),
      }));
    const near = await this.repository.nearCounts([row.id]);
    return {
      ...rowView(
        row,
        near.get(row.id) ?? 0,
        row.duplicateOf ? distanceMeters(here, point(row.duplicateOf)) : null,
      ),
      nearbySpots: nearby,
    };
  }

  private async audit(
    actor: AuthUser,
    action:
      'cruising.osm_venue_resolved' | 'cruising.osm_change_applied' | 'cruising.osm_change_kept',
    venue: { osmType: string; osmId: bigint; spotId: string | null },
    label: string,
    details: Record<string, unknown>,
  ) {
    await this.activity.record(actor, {
      action,
      targetId: venue.spotId,
      targetLabel: label,
      details: { osmType: venue.osmType, osmId: String(venue.osmId), ...details },
    });
  }

  // ---- Resolving a possible duplicate ---------------------------------------------------------

  async resolve(actor: AuthUser, id: string, input: ResolveInput, now = new Date()) {
    const result = await this.repository
      .withVenue(id, async (tx) => {
        const venue = tx.venue;
        if (venue.state !== 'DUPLICATE') {
          throw conflict('This venue is not a possible duplicate', 'OSM_NOT_DUPLICATE');
        }
        const decided = { decidedById: actor.id, decidedAt: now };
        const candidate = candidateFromStored(
          venue.tags as Record<string, string>,
          point(venue),
          baseOf(venue),
        );
        if (input.action === 'skip') {
          await tx.updateVenue({ state: 'SKIPPED', ...decided });
          return {
            spotId: null as string | null,
            label: String((venue.tags as Record<string, string>)['name'] ?? ''),
          };
        }
        if (!candidate) throw conflict('This venue no longer qualifies', 'OSM_NO_CHANGE');
        if (input.action === 'create') {
          const fields = candidateFields(candidate);
          const slug = await uniqueSlug(spotSlugBase(candidate.name), (value) =>
            tx.slugTaken(value),
          );
          const spot = await tx.createSpot({
            slug,
            name: candidate.name,
            type: candidate.kind,
            lat: candidate.lat,
            lng: candidate.lng,
            countryCode: venue.countryCode,
            city: candidate.city ?? '',
            citySlug: candidate.city ? citySlugOf(candidate.city) : 'other',
            description: '',
            tags: candidateSpotTags(candidate),
            openingHours: candidate.openingHours,
            timeZone: spotTimeZone(candidate.lat, candidate.lng),
            status: 'PENDING',
            createdById: null,
          });
          await tx.updateVenue({
            state: 'LINKED',
            origin: 'CREATED',
            spotId: spot.id,
            duplicateOfSpotId: null,
            osmFields: [...CREATED_FIELDS],
            anchorLat: candidate.lat,
            anchorLng: candidate.lng,
            appliedHash: appliedHash(fields, CREATED_FIELDS, false),
            ...decided,
          });
          return { spotId: spot.id, label: candidate.name };
        }
        // merge: only the spot's empty fields are filled; nothing a person wrote is overwritten.
        const targetId = venue.duplicateOfSpotId;
        const target = targetId ? await tx.lockSpot(targetId) : null;
        if (!target) throw conflict('The spot is gone', 'OSM_NOT_DUPLICATE');
        if (target.status === 'REMOVED') {
          throw conflict('The spot was removed by moderation', 'SPOT_REMOVED');
        }
        if (await tx.linkedVenueOf(target.id)) {
          throw conflict('The spot is already linked to an OpenStreetMap venue', 'OSM_SPOT_LINKED');
        }
        const filled: OsmField[] = [];
        const spotData: Prisma.CruisingSpotUncheckedUpdateInput = {};
        if (!target.openingHours?.trim() && candidate.openingHours) {
          spotData.openingHours = candidate.openingHours;
          filled.push('hours');
        }
        if (candidate.website) filled.push('website');
        if (candidate.accessible && !target.tags.includes('ACCESSIBLE')) {
          spotData.tags = sortSpotTags([...target.tags, 'ACCESSIBLE']);
          filled.push('tags');
        }
        if (Object.keys(spotData).length > 0) await tx.updateSpot(target.id, spotData);
        const after: MappedFields = {
          name: target.name,
          type: target.type,
          city: target.city,
          lat: Number(target.lat),
          lng: Number(target.lng),
          hours: (spotData.openingHours as string | undefined) ?? target.openingHours,
          website: candidate.website,
          tags: (spotData.tags as typeof target.tags | undefined) ?? target.tags,
        };
        await tx.updateVenue({
          state: 'LINKED',
          origin: 'MERGED',
          spotId: target.id,
          duplicateOfSpotId: null,
          osmFields: filled,
          anchorLat: Number(target.lat),
          anchorLng: Number(target.lng),
          appliedHash: appliedHash(after, filled, true),
          ...decided,
        });
        return { spotId: target.id, label: target.slug };
      })
      .catch((error: unknown) => {
        if (isUniqueViolation(error)) {
          throw conflict('The spot is already linked to an OpenStreetMap venue', 'OSM_SPOT_LINKED');
        }
        throw error;
      });
    if (!result) throw new NotFoundException('Venue not found');
    const row = await this.repository.findVenue(id);
    await this.audit(
      actor,
      'cruising.osm_venue_resolved',
      row ?? { osmType: '', osmId: 0n, spotId: null },
      result.label,
      {
        action: input.action,
      },
    );
    return this.detail(id);
  }

  // ---- A flagged change -----------------------------------------------------------------------

  /** Takes the OSM values of the chosen fields of a flagged row. */
  async apply(actor: AuthUser, id: string, input: ApplyInput) {
    const result = await this.repository.withVenue(id, async (tx) => {
      const venue = tx.venue;
      const incoming = incomingOf(venue);
      if (venue.state !== 'LINKED' || venue.change !== 'CHANGED' || !incoming || !venue.spotId) {
        throw conflict('Nothing to apply', 'OSM_NO_CHANGE');
      }
      const owned = new Set(venue.osmFields as OsmField[]);
      const chosen = (input.fields as OsmField[]).filter((field) => owned.has(field));
      const spot = await tx.lockSpot(venue.spotId);
      if (!spot) throw conflict('Nothing to apply', 'OSM_NO_CHANGE');
      const merged = venue.origin === 'MERGED';
      const was = spotFields(spot, venue);
      const uneditedBefore = isUnedited(updateVenueOf(venue), { status: spot.status, fields: was });
      const to = candidateFields(incoming.candidate);
      const data: Prisma.CruisingSpotUncheckedUpdateInput = {};
      const next: MappedFields = { ...was };
      const applied: OsmField[] = [];
      let anchor: { lat: number; lng: number } | null = null;
      for (const field of chosen) {
        switch (field) {
          case 'name':
            data.name = to.name;
            next.name = to.name;
            break;
          case 'type':
            data.type = incoming.candidate.kind;
            next.type = to.type;
            break;
          case 'city':
            data.city = to.city;
            data.citySlug = to.city ? citySlugOf(to.city) : 'other';
            next.city = to.city;
            break;
          case 'position':
            data.lat = to.lat;
            data.lng = to.lng;
            data.timeZone = spotTimeZone(to.lat, to.lng);
            next.lat = to.lat;
            next.lng = to.lng;
            anchor = { lat: to.lat, lng: to.lng };
            break;
          case 'hours':
            // Hours that fail the checks are never shown: they stay out.
            if (!to.hours) continue;
            data.openingHours = to.hours;
            next.hours = to.hours;
            break;
          case 'website':
            next.website = to.website;
            break;
          case 'tags': {
            const tags = merged
              ? sortSpotTags(
                  to.tags.includes('ACCESSIBLE')
                    ? [...was.tags, 'ACCESSIBLE']
                    : was.tags.filter((tag) => tag !== 'ACCESSIBLE'),
                )
              : to.tags;
            data.tags = tags;
            next.tags = tags;
            break;
          }
        }
        applied.push(field);
      }
      if (applied.length === 0) throw conflict('Nothing to apply', 'OSM_NO_CHANGE');
      if (Object.keys(data).length > 0) await tx.updateSpot(spot.id, data);
      const tags = acceptedTags(venue, incoming.tags, applied.includes('website'));
      await tx.updateVenue({
        osmVersion: incoming.version,
        osmEditedAt: venue.osmEditedAt,
        lat: incoming.candidate.lat,
        lng: incoming.candidate.lng,
        tags,
        incomingTags: Prisma.DbNull,
        incomingVersion: null,
        incomingLat: null,
        incomingLng: null,
        change: 'NONE',
        ...(applied.includes('website') ? { websiteHidden: false } : {}),
        ...(anchor ? { anchorLat: anchor.lat, anchorLng: anchor.lng } : {}),
        ...(uneditedBefore
          ? { appliedHash: appliedHash(next, venue.osmFields as OsmField[], merged) }
          : {}),
      });
      return { venue, applied, label: spot.slug };
    });
    if (!result) throw new NotFoundException('Venue not found');
    await this.audit(actor, 'cruising.osm_change_applied', result.venue, result.label, {
      fields: result.applied,
      source: 'team',
    });
    return this.detail(id);
  }

  /** Accepts the OSM version as seen and lifts the flag; the spot is not touched. */
  async keep(actor: AuthUser, id: string) {
    const result = await this.repository.withVenue(id, async (tx) => {
      const venue = tx.venue;
      if (venue.state !== 'LINKED' || venue.change === 'NONE' || !venue.spotId) {
        throw conflict('Nothing to keep', 'OSM_NO_CHANGE');
      }
      await this.lift(tx, venue);
      return { venue, label: venue.spot?.slug ?? '' };
    });
    if (!result) throw new NotFoundException('Venue not found');
    await this.audit(actor, 'cruising.osm_change_kept', result.venue, result.label, {
      change: result.venue.change,
    });
    return this.detail(id);
  }

  private async lift(tx: VenueTx, venue: VenueWithSpot): Promise<void> {
    const incoming = incomingOf(venue);
    const spot = venue.spot;
    await tx.updateVenue({
      change: 'NONE',
      incomingTags: Prisma.DbNull,
      incomingVersion: null,
      incomingLat: null,
      incomingLng: null,
      ...(incoming
        ? {
            osmVersion: incoming.version,
            lat: incoming.candidate.lat,
            lng: incoming.candidate.lng,
            tags: acceptedTags(venue, incoming.tags, false),
          }
        : {}),
      ...(spot ? { anchorLat: Number(spot.lat), anchorLng: Number(spot.lng) } : {}),
    });
  }

  // ---- Bulk -----------------------------------------------------------------------------------

  async bulk(actor: AuthUser, input: BulkInput) {
    const done: string[] = [];
    const refused: { id: string; reason: BulkRefusal }[] = [];
    const ids = [...new Set(input.ids)].slice(0, OSM_BULK_MAX);
    for (const id of ids) {
      const row = await this.repository.findVenue(id);
      const reason = row ? this.refusal(row, input.action) : 'NOT_PENDING';
      if (reason || !row) {
        refused.push({ id, reason: reason ?? 'NOT_PENDING' });
        continue;
      }
      try {
        if (input.action === 'approve') await this.cruising.approveSpot(actor, row.spotId!);
        else if (input.action === 'reject') {
          await this.cruising.rejectSpot(actor, row.spotId!, input.reason!);
        } else {
          await this.repository.withVenue(id, async (tx) => {
            if (tx.venue.change === 'NONE') throw conflict('Nothing to keep', 'OSM_NO_CHANGE');
            await this.lift(tx, tx.venue);
          });
        }
        done.push(id);
      } catch (error) {
        if (error instanceof ConflictException || error instanceof NotFoundException) {
          refused.push({ id, reason: 'NOT_PENDING' });
        } else throw error;
      }
    }
    await this.activity.record(actor, {
      action: 'cruising.osm_bulk',
      targetLabel: `${input.action} ${ids.length}`,
      details: { action: input.action, done, refused },
    });
    return { done, refused };
  }

  /** Why a row cannot be decided in bulk, or null. */
  private refusal(row: VenueRow, action: BulkInput['action']): BulkRefusal | null {
    if (action === 'keep') {
      return row.state === 'LINKED' && row.change !== 'NONE' && row.spotId ? null : 'NOT_PENDING';
    }
    if (row.state === 'DUPLICATE') return 'DUPLICATE';
    if (row.state !== 'LINKED' || !row.spot || row.spot.status !== 'PENDING') return 'NOT_PENDING';
    if (row.needsCity) return 'NEEDS_CITY';
    if (row.nearSchool) return 'NEAR_SCHOOL';
    if (row.change === 'CHANGED') return 'CHANGED';
    if (row.change !== 'NONE') return 'FLAGGED';
    return null;
  }
}

function incomingOf(
  venue: VenueWithSpot,
): { tags: Record<string, string>; version: number; candidate: OsmCandidate } | null {
  if (!venue.incomingTags || venue.incomingVersion === null) return null;
  const tags = venue.incomingTags as Record<string, string>;
  // The incoming point, not the stored one: a move waiting for the team is applied to the new place.
  const at =
    venue.incomingLat !== null && venue.incomingLng !== null
      ? { lat: Number(venue.incomingLat), lng: Number(venue.incomingLng) }
      : point(venue);
  const candidate = candidateFromStored(tags, at, baseOf(venue));
  return candidate ? { tags, version: venue.incomingVersion, candidate } : null;
}

/**
 * The tags a row keeps once the team has seen the incoming ones. The website is the one tag that
 * goes public by itself, so the old one stays unless the team chose the new one.
 */
function acceptedTags(
  venue: VenueWithSpot,
  incoming: Record<string, string>,
  takeWebsite: boolean,
): Record<string, string> {
  return takeWebsite ? { ...incoming } : withAcceptedWebsite(venue.tags, incoming);
}

function baseOf(venue: VenueWithSpot) {
  return {
    type: venue.osmType,
    id: venue.osmId,
    version: venue.osmVersion,
    editedAt: venue.osmEditedAt,
  };
}
