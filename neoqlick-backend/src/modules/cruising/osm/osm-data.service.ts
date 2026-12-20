import { Injectable } from '@nestjs/common';
import { OsmRepository } from './osm.repository.js';
import { osmUrl, type OsmField } from './osm.rules.js';
import { websiteOfTags } from './osm-import.service.js';

export const ODBL_URI = 'https://opendatacommons.org/licenses/odbl/1-0/';
export const OSM_CREDIT = '© OpenStreetMap contributors';
export const OSM_COPYRIGHT_URL = 'https://www.openstreetmap.org/copyright';
/** The file is built at most once an hour. */
export const OSM_DATA_TTL_MS = 60 * 60 * 1000;

/**
 * The ODbL file of the LIVE imported spots: the fields that came from OpenStreetMap, as the team
 * publishes them, and nothing a member wrote or did.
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
      const fields = new Set(row.osmFields as OsmField[]);
      const properties: Record<string, unknown> = {
        osm_type: row.osmType.toLowerCase(),
        osm_id: String(row.osmId),
        osm_version: row.osmVersion,
        osm_url: osmUrl(row.osmType, row.osmId),
      };
      if (fields.has('name')) properties['name'] = spot.name;
      if (fields.has('type')) properties['kind'] = spot.type;
      if (fields.has('city')) properties['city'] = spot.city;
      if (fields.has('hours') && spot.openingHours) properties['opening_hours'] = spot.openingHours;
      const website = row.websiteHidden ? null : websiteOfTags(row.tags);
      if (fields.has('website') && website) properties['website'] = website;
      if (fields.has('tags')) {
        // A merged spot owns ACCESSIBLE only; a created one all of its tags.
        if (row.origin === 'MERGED') {
          if (spot.tags.includes('ACCESSIBLE')) properties['wheelchair'] = 'yes';
        } else {
          properties['tags'] = spot.tags;
        }
      }
      return [
        {
          type: 'Feature' as const,
          // A merged spot's pin is a member's or the team's: only an OSM position goes in the file.
          geometry: fields.has('position')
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
