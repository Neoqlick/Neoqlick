import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  OSM_FILTERS,
  OsmiumExtractor,
  exportArgs,
  filterArgs,
  parseExportLine,
} from './osm-extract.js';
import { OsmRunError } from './osm-error.js';

const FIXTURES = join(import.meta.dirname, '../../../../test/fixtures/osm');
const RECORDED = readFileSync(join(FIXTURES, 'tiny.expected.geojsonseq'), 'utf8')
  .split('\n')
  .filter((line) => line.trim() !== '');

describe('parsing osmium export lines', () => {
  it('reads a node: its position, version, time and tags', () => {
    const element = parseExportLine(RECORDED[0]!)!;
    expect(element).toMatchObject({
      type: 'NODE',
      id: 1n,
      version: 3,
      lat: 40.415,
      lng: -3.7,
      tags: { amenity: 'bar', lgbtq: 'primary', name: 'Bar Uno', phone: '+34 600 000 000' },
    });
    expect(element.editedAt.toISOString()).toBe('2026-01-02T03:04:05.000Z');
  });

  it('gives a way the centre of its bounding box at 5 decimals', () => {
    const way = RECORDED.map((line) => parseExportLine(line)).find((e) => e?.type === 'WAY')!;
    expect(way.id).toBe(10n);
    expect(way.lat).toBe(40.4005);
    expect(way.lng).toBe(-3.6895);
    expect(way.box).toEqual({ minLat: 40.4, maxLat: 40.401, minLng: -3.69, maxLng: -3.689 });
  });

  it('reads a relation, a record separator and a text timestamp', () => {
    const line =
      '\u001e{"type":"Feature","geometry":{"type":"MultiPolygon","coordinates":[[[[1,2],[1,3],[2,3],[1,2]]]]},"properties":{"@type":"relation","@id":7,"@version":2,"@timestamp":"2026-02-03T04:05:06Z","name":"R"}}';
    expect(parseExportLine(line)).toMatchObject({ type: 'RELATION', id: 7n, lat: 2.5, lng: 1.5 });
  });

  it('skips what is not an element and refuses a line that is not JSON', () => {
    expect(parseExportLine('')).toBeNull();
    expect(
      parseExportLine('{"type":"Feature","geometry":null,"properties":{"@type":"node"}}'),
    ).toBeNull();
    expect(
      parseExportLine(
        '{"type":"Feature","geometry":{"type":"Point","coordinates":[1,2]},"properties":{"@type":"node","@id":1,"@version":1}}',
      ),
    ).toBeNull();
    expect(() => parseExportLine('{not json')).toThrow(OsmRunError);
  });

  it('ignores the @ attributes among the tags', () => {
    const element = parseExportLine(RECORDED[1]!)!;
    expect(Object.keys(element.tags).some((key) => key.startsWith('@'))).toBe(false);
  });
});

describe('the osmium commands', () => {
  it('keeps the venue tags, the school tags and the towns, and nothing goes through a shell', () => {
    const args = filterArgs('/work/in.osm.pbf', '/work/out.osm.pbf');
    expect(args.slice(0, 5)).toEqual([
      'tags-filter',
      '--overwrite',
      '-o',
      '/work/out.osm.pbf',
      '/work/in.osm.pbf',
    ]);
    expect(args.slice(5)).toEqual([...OSM_FILTERS]);
    expect(OSM_FILTERS).toContain('nwr/lgbtq');
    expect(OSM_FILTERS).toContain('nwr/gay');
    expect(OSM_FILTERS).toContain('nwr/amenity=school,kindergarten,childcare');
    expect(OSM_FILTERS).toContain('nwr/leisure=playground');
    expect(OSM_FILTERS).toContain('n/place=city,town,village');
    for (const prefix of ['disused', 'abandoned', 'was', 'demolished']) {
      expect(OSM_FILTERS).toContain(`nwr/${prefix}:lgbtq`);
    }
  });

  it('exports the version and the time', () => {
    const args = exportArgs('in', 'out');
    expect(args).toContain('type,id,version,timestamp');
    expect(args).toContain('geojsonseq');
  });

  it('are the ones the CI step runs in the API image', () => {
    const workflow = readFileSync(
      join(import.meta.dirname, '../../../../../.github/workflows/backend.yml'),
      'utf8',
    );
    const flags = '-f geojsonseq -a type,id,version,timestamp -x print_record_separator=false';
    expect(workflow).toContain(OSM_FILTERS.join(' '));
    expect(workflow).toContain(flags);
    expect(exportArgs('i', 'o').join(' ')).toContain(flags);
  });

  it('says it is not available when the command does not exist', async () => {
    expect(await new OsmiumExtractor('definitely-not-osmium-xyz').available()).toBe(false);
  });
});

const osmium = process.env['OSMIUM_BIN'] ?? 'osmium';
const hasOsmium = spawnSync(osmium, ['--version']).status === 0;

describe.skipIf(!hasOsmium)('the real osmium command (where it is installed)', () => {
  it('filters and exports the fixture the way the recorded output says', async () => {
    const extractor = new OsmiumExtractor(osmium);
    expect(await extractor.available()).toBe(true);
    // The work files sit next to the input: use a folder of our own.
    const dir = mkdtempSync(join(tmpdir(), 'neoqlick-osm-spec-'));
    const found = [];
    try {
      copyFileSync(join(FIXTURES, 'tiny.osm'), join(dir, 'tiny.osm'));
      for await (const element of extractor.elements(
        join(dir, 'tiny.osm'),
        new AbortController().signal,
      )) {
        found.push(element);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const expected = RECORDED.map((line) => parseExportLine(line)!).filter(
      (element, index, all) =>
        index === 0 ||
        `${element.type}${element.id}` !== `${all[index - 1]!.type}${all[index - 1]!.id}`,
    );
    expect(found.map((e) => `${e.type}:${e.id}:${e.version}`)).toEqual(
      expected.map((e) => `${e.type}:${e.id}:${e.version}`),
    );
  });
});
