import { Injectable } from '@nestjs/common';
import { OsmRepository } from './osm.repository.js';
import { candidateFields, candidateFromStored, osmUrl, type OsmField } from './osm.rules.js';
import { websiteOfTags } from './osm-import.service.js';

export const ODBL_URI = 'https://opendatacommons.org/licenses/odbl/1-0/';
export const OSM_CREDIT = '© OpenStreetMap contributors';
export const OSM_COPYRIGHT_URL = 'https://www.openstreetmap.org/copyright';
/** The file is built at most once an hour. */
export const OSM_DATA_TTL_MS = 60 * 60 * 1000;

/**
 * The ODbL file of the LIVE imported spots: the fields that came from OpenStreetMap and still have
 * the value OpenStreetMap gave, and nothing a member or the team wrote or did.
 */
@Injectable()
export class OsmDataService {
  private cached: { builtAt: number; body: string } | null = null;

  constructor(private readonly repository: OsmRepository) {}

  /** Forgets the built file (tests, and a deploy never needs it: the process restarts). */
  reset(): void {
    this.cached = null;
  }

  async file(now = Date.now()): Promise<string> {
    if (this.cached && now - this.cached.builtAt < OSM_DATA_TTL_MS) return this.cached.body;
    const body = JSON.stringify(await this.build());
    this.cached = { builtAt: now, body };
    return body;
  }

  private async build() {
    const rows = await this.repository.liveVenues();
    const features = rows.flatMap((row) => {
      const spot = row.spot;
      if (!spot) return [];
      const owned = new Set(row.osmFields as OsmField[]);
      const properties: Record<string, unknown> = {
        osm_type: row.osmType.toLowerCase(),
        osm_id: String(row.osmId),
        osm_version: row.osmVersion,
        osm_url: osmUrl(row.osmType, row.osmId),
      };
      // A field is OSM's data only while the spot still has the value OSM gave (the row's accepted
      // tags): once a member or the team changes it, it is theirs and stays out of the file.
      const osm = candidateFromStored(row.tags as Record<string, string>, {
        lat: Number(row.lat),
        lng: Number(row.lng),
      });
      const given = osm ? candidateFields(osm) : null;
      let position = false;
      if (given) {
        if (owned.has('name') && spot.name === given.name) properties['name'] = spot.name;
        if (owned.has('type') && spot.type === given.type) properties['kind'] = spot.type;
        if (owned.has('city') && spot.city === given.city) properties['city'] = spot.city;
        if (owned.has('hours') && given.hours && spot.openingHours === given.hours) {
          properties['opening_hours'] = spot.openingHours;
        }
        // The only tag OSM gives a spot is wheelchair access; the team's other tags are not OSM's.
        if (
          owned.has('tags') &&
          given.tags.includes('ACCESSIBLE') &&
          spot.tags.includes('ACCESSIBLE')
        ) {
          properties['wheelchair'] = 'yes';
        }
        position =
          owned.has('position') && Number(spot.lat) === given.lat && Number(spot.lng) === given.lng;
      }
      const website = row.websiteHidden ? null : websiteOfTags(row.tags);
      if (owned.has('website') && website) properties['website'] = website;
      return [
        {
          type: 'Feature' as const,
          // A pin that is not OSM's (a member's, or moved by the team) is not in the file.
          geometry: position
            ? { type: 'Point' as const, coordinates: [Number(spot.lng), Number(spot.lat)] }
            : null,
          properties,
        },
      ];
    });
    return {
      type: 'FeatureCollection' as const,
      license: ODBL_URI,
      attribution: OSM_CREDIT,
      attribution_url: OSM_COPYRIGHT_URL,
      features,
    };
  }
}
