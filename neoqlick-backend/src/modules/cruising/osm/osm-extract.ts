import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { boxCentre, type OsmBox, type OsmElement, type OsmElementType } from './osm.rules.js';
import { OsmRunError } from './osm-error.js';

/** The filters of `osmium tags-filter`: the venue tags, the school tags and the towns. */
export const OSM_FILTERS: readonly string[] = [
  'nwr/lgbtq',
  'nwr/gay',
  'nwr/disused:lgbtq',
  'nwr/abandoned:lgbtq',
  'nwr/was:lgbtq',
  'nwr/demolished:lgbtq',
  'nwr/disused:gay',
  'nwr/abandoned:gay',
  'nwr/was:gay',
  'nwr/demolished:gay',
  'nwr/amenity=school,kindergarten,childcare',
  'nwr/leisure=playground',
  'n/place=city,town,village',
];

/** The arguments of the two osmium commands (an array: nothing goes through a shell). */
export function filterArgs(input: string, output: string): string[] {
  return ['tags-filter', '--overwrite', '-o', output, input, ...OSM_FILTERS];
}
export function exportArgs(input: string, output: string): string[] {
  return [
    'export',
    '--overwrite',
    '-f',
    'geojsonseq',
    '-a',
    'type,id,version,timestamp',
    '-x',
    'print_record_separator=false',
    '-o',
    output,
    input,
  ];
}

function boxOf(coordinates: unknown, box: OsmBox | null): OsmBox | null {
  if (!Array.isArray(coordinates)) return box;
  if (typeof coordinates[0] === 'number' && typeof coordinates[1] === 'number') {
    const [lng, lat] = coordinates as [number, number];
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return box;
    return box
      ? {
          minLat: Math.min(box.minLat, lat),
          maxLat: Math.max(box.maxLat, lat),
          minLng: Math.min(box.minLng, lng),
          maxLng: Math.max(box.maxLng, lng),
        }
      : { minLat: lat, maxLat: lat, minLng: lng, maxLng: lng };
  }
  let result = box;
  for (const part of coordinates) result = boxOf(part, result);
  return result;
}

const TYPES: Record<string, OsmElementType> = { node: 'NODE', way: 'WAY', relation: 'RELATION' };

/** One line of `osmium export -f geojsonseq`: an element, or null when it is unusable. */
export function parseExportLine(line: string): OsmElement | null {
  const text = (line.startsWith('\u001e') ? line.slice(1) : line).trim();
  if (text === '') return null;
  let feature: unknown;
  try {
    feature = JSON.parse(text);
  } catch {
    throw new OsmRunError('BAD_FILE', 'unreadable export line');
  }
  if (typeof feature !== 'object' || feature === null) return null;
  const { geometry, properties } = feature as {
    geometry?: { coordinates?: unknown } | null;
    properties?: Record<string, unknown>;
  };
  if (!properties) return null;
  const type = TYPES[String(properties['@type'])];
  const id = properties['@id'];
  const version = properties['@version'];
  if (!type || (typeof id !== 'number' && typeof id !== 'string')) return null;
  if (typeof version !== 'number' || !Number.isInteger(version)) return null;
  const stamp = properties['@timestamp'];
  const editedAt =
    typeof stamp === 'number' ? new Date(stamp * 1000) : new Date(String(stamp ?? ''));
  if (Number.isNaN(editedAt.getTime())) return null;
  const box = boxOf(geometry?.coordinates, null);
  if (!box) return null;
  const centre = boxCentre(box);
  const tags: Record<string, string> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (!key.startsWith('@') && typeof value === 'string') tags[key] = value;
  }
  return { type, id: BigInt(id), version, editedAt, lat: centre.lat, lng: centre.lng, box, tags };
}

/**
 * The osmium side of the job. Injectable: tests hand elements over without the binary.
 */
export abstract class OsmExtractor {
  /** Whether the command can be run (the API answers 503 otherwise). */
  abstract available(): Promise<boolean>;
  /** Filters `input` and returns its elements; its work files sit next to `input` (the caller deletes them). */
  abstract elements(input: string, signal: AbortSignal): AsyncIterable<OsmElement>;
}

function run(bin: string, args: string[], signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'ignore', 'ignore'], signal });
    child.once('error', (error) =>
      reject(error.name === 'AbortError' ? new OsmRunError('TIMEOUT') : new OsmRunError('OSMIUM')),
    );
    child.once('close', (code) => {
      if (code === 0) resolve();
      else reject(new OsmRunError('OSMIUM', `exit ${code}`));
    });
  });
}

export class OsmiumExtractor extends OsmExtractor {
  constructor(private readonly bin: string) {
    super();
  }

  available(): Promise<boolean> {
    return new Promise((resolve) => {
      const child = spawn(this.bin, ['--version'], { stdio: 'ignore' });
      child.once('error', () => resolve(false));
      child.once('close', (code) => resolve(code === 0));
    });
  }

  async *elements(input: string, signal: AbortSignal): AsyncIterable<OsmElement> {
    const filtered = `${input}.filtered.osm.pbf`;
    const exported = `${input}.export.geojsonseq`;
    await run(this.bin, filterArgs(input, filtered), signal);
    await run(this.bin, exportArgs(filtered, exported), signal);
    const lines = createInterface({ input: createReadStream(exported), crlfDelay: Infinity });
    let previous = '';
    for await (const line of lines) {
      const element = parseExportLine(line);
      if (!element) continue;
      // A closed way is exported as a line and as an area: the same element twice in a row.
      const key = `${element.type}:${element.id}`;
      if (key === previous) continue;
      previous = key;
      yield element;
    }
  }
}
