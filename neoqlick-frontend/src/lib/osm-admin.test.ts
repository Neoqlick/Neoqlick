import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import {
  activeFlags,
  countryRows,
  emptiedRequired,
  readCandidate,
  OSM_COUNTRIES,
  incomingDiff,
  incomingMove,
  kindOfTags,
  metersBetween,
  OSM_BULK_MAX,
  osmErrorKey,
  parseApplyFields,
  parseBulk,
  parseQueueFilter,
  queueHref,
  queueQuery,
  refusalKey,
  selectionText,
  unchangedFields,
} from './osm-admin';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('the queue’s filter', () => {
  it('reads only what it knows and falls back to page 1', () => {
    expect(
      parseQueueFilter({
        country: 'es',
        state: 'DUPLICATE',
        change: 'CHANGED',
        kind: 'SAUNA',
        needsCity: 'true',
        page: '3',
      }),
    ).toEqual({
      country: 'ES',
      state: 'DUPLICATE',
      change: 'CHANGED',
      kind: 'SAUNA',
      needsCity: true,
      page: 3,
    });
    expect(
      parseQueueFilter({ country: 'HT', state: 'x', change: 'y', kind: 'BEACH', page: '-4' }),
    ).toEqual({
      country: undefined,
      state: undefined,
      change: undefined,
      kind: undefined,
      needsCity: undefined,
      page: 1,
    });
    expect(parseQueueFilter({ page: 'abc' }).page).toBe(1);
  });

  it('writes an address that reads back as the same filter', () => {
    const filter = parseQueueFilter({
      country: 'MX',
      change: 'FLAGGED',
      needsCity: 'true',
      page: '2',
    });
    expect(queueQuery(filter)).toEqual({
      country: 'MX',
      change: 'FLAGGED',
      needsCity: 'true',
      page: '2',
    });
    expect(queueHref(filter)).toBe(
      '/admin/cruising/osm?view=queue&country=MX&change=FLAGGED&needsCity=true&page=2',
    );
    expect(queueHref(parseQueueFilter({}))).toBe('/admin/cruising/osm?view=queue');
  });
});

describe('a row’s flags', () => {
  it('lists the ones that are on, the school first', () => {
    expect(
      activeFlags({
        possibleDuplicate: true,
        needsCity: true,
        nearSchool: true,
        changed: true,
        nearOthers: 2,
      }),
    ).toEqual(['nearSchool', 'needsCity', 'possibleDuplicate', 'changed', 'nearOthers']);
    expect(
      activeFlags({
        possibleDuplicate: false,
        needsCity: false,
        nearSchool: false,
        changed: false,
        nearOthers: 0,
      }),
    ).toEqual([]);
  });

  it('reads a refusal reason it has no words for as flagged', () => {
    expect(refusalKey('NEAR_SCHOOL')).toBe('NEAR_SCHOOL');
    expect(refusalKey('SOMETHING_NEW')).toBe('FLAGGED');
  });
});

describe('a bulk request', () => {
  const form = (entries: [string, string][]) => {
    const data = new FormData();
    for (const [key, value] of entries) data.append(key, value);
    return data;
  };

  it('takes the ticked rows once each, for a known action', () => {
    expect(
      parseBulk(
        form([
          ['action', 'approve'],
          ['ids', uuid(1)],
          ['ids', uuid(2)],
          ['ids', uuid(1)],
        ]),
      ),
    ).toEqual({ ok: true, action: 'approve', ids: [uuid(1), uuid(2)] });
    expect(
      parseBulk(
        form([
          ['action', 'keep'],
          ['ids', uuid(1)],
        ]),
      ),
    ).toMatchObject({ ok: true });
  });

  it('refuses no rows, an unknown action and anything that is not an id', () => {
    expect(parseBulk(form([['action', 'approve']]))).toEqual({ ok: false, error: 'none' });
    expect(
      parseBulk(
        form([
          ['action', 'approve'],
          ['ids', 'x'],
        ]),
      ),
    ).toEqual({
      ok: false,
      error: 'none',
    });
    expect(
      parseBulk(
        form([
          ['action', 'delete'],
          ['ids', uuid(1)],
        ]),
      ),
    ).toEqual({
      ok: false,
      error: 'action',
    });
  });

  it('holds at 50 rows and refuses 51', () => {
    const ids = (count: number): [string, string][] =>
      Array.from({ length: count }, (_, i) => ['ids', uuid(i + 1)]);
    expect(parseBulk(form([['action', 'approve'], ...ids(OSM_BULK_MAX)]))).toMatchObject({
      ok: true,
    });
    expect(parseBulk(form([['action', 'approve'], ...ids(OSM_BULK_MAX + 1)]))).toEqual({
      ok: false,
      error: 'tooMany',
    });
  });

  it('needs a reason of at least five characters to reject, and only then', () => {
    expect(
      parseBulk(
        form([
          ['action', 'reject'],
          ['ids', uuid(1)],
        ]),
      ),
    ).toEqual({
      ok: false,
      error: 'reason',
    });
    expect(
      parseBulk(
        form([
          ['action', 'reject'],
          ['ids', uuid(1)],
          ['reason', ' abcd '],
        ]),
      ),
    ).toEqual({ ok: false, error: 'reason' });
    expect(
      parseBulk(
        form([
          ['action', 'reject'],
          ['ids', uuid(1)],
          ['reason', ' too far from it '],
        ]),
      ),
    ).toEqual({ ok: true, action: 'reject', ids: [uuid(1)], reason: 'too far from it' });
    // Approving never sends a reason.
    expect(
      parseBulk(
        form([
          ['action', 'approve'],
          ['ids', uuid(1)],
          ['reason', 'text here'],
        ]),
      ),
    ).toEqual({ ok: true, action: 'approve', ids: [uuid(1)] });
  });
});

describe('the incoming values against the spot’s', () => {
  const base = {
    spot: {
      name: 'Sauna Centro',
      type: 'SAUNA',
      city: 'Madrid',
      lat: 40.4,
      lng: -3.7,
      openingHours: 'Mo-Fr 12:00-22:00',
      tags: ['INDOOR'],
    },
    website: null,
    incomingLat: null,
    incomingLng: null,
  };

  it('maps OpenStreetMap’s tags to a kind as the API does', () => {
    expect(kindOfTags({ leisure: 'sauna' })).toBe('SAUNA');
    expect(kindOfTags({ amenity: 'nightclub' })).toBe('BAR_CLUB');
    expect(kindOfTags({ amenity: 'pub' })).toBe('BAR_CLUB');
    expect(kindOfTags({ amenity: 'cinema' })).toBe('CINEMA');
    expect(kindOfTags({ amenity: 'restaurant' })).toBeNull();
    expect(kindOfTags(null)).toBeNull();
  });

  it('marks only the fields that differ', () => {
    const diff = incomingDiff({
      ...base,
      incomingTags: {
        name: 'Sauna Centro Madrid',
        leisure: 'sauna',
        'addr:city': 'Madrid',
        opening_hours: 'Mo-Fr 12:00-22:00',
        website: 'https://sauna.example.org',
        wheelchair: 'yes',
      },
    });
    const differs = Object.fromEntries(diff.map((row) => [row.field, row.differs]));
    expect(differs).toEqual({
      name: true,
      type: false,
      city: false,
      position: true,
      hours: false,
      website: true,
      tags: true,
    });
    expect(diff.find((row) => row.field === 'name')).toMatchObject({
      current: 'Sauna Centro',
      incoming: 'Sauna Centro Madrid',
    });
  });

  it('is empty for a row with nothing incoming or no spot', () => {
    expect(incomingDiff({ ...base, incomingTags: null })).toEqual([]);
    expect(incomingDiff({ ...base, spot: null, incomingTags: { name: 'x' } })).toEqual([]);
  });

  it('says how far a changed position is', () => {
    expect(incomingMove(base)).toBeNull();
    const meters = incomingMove({ ...base, incomingLat: 40.4009, incomingLng: -3.7 });
    expect(meters).toBeGreaterThan(95);
    expect(meters).toBeLessThan(105);
    expect(metersBetween({ lat: 0, lng: 0 }, { lat: 0, lng: 0 })).toBe(0);
  });

  it('takes the ticked fields in the API’s order, each once, and drops the rest', () => {
    expect(parseApplyFields(['website', 'name', 'name', 'evil', 'tags'])).toEqual([
      'name',
      'website',
      'tags',
    ]);
    expect(parseApplyFields([])).toEqual([]);
  });
});

describe('words for the API’s refusals', () => {
  const refused = (status: number, problem: Record<string, unknown> = {}) =>
    new ApiError(status, { title: 'x', ...problem });

  it('tells each of the import’s 409 codes', () => {
    expect(osmErrorKey(refused(409, { code: 'OSM_RUN_BUSY' }))).toBe('runBusy');
    expect(osmErrorKey(refused(409, { code: 'OSM_RUN_TOO_SOON' }))).toBe('runTooSoon');
    expect(osmErrorKey(refused(409, { code: 'OSM_NOT_DUPLICATE' }))).toBe('notDuplicate');
    expect(osmErrorKey(refused(409, { code: 'SPOT_REMOVED' }))).toBe('spotRemoved');
    expect(osmErrorKey(refused(409, { code: 'OSM_SPOT_LINKED' }))).toBe('spotLinked');
    expect(osmErrorKey(refused(409, { code: 'OSM_NO_CHANGE' }))).toBe('noChange');
    expect(osmErrorKey(refused(409, { detail: 'The city is still missing' }))).toBe('cityMissing');
  });

  it('tells a 400 by what it is about', () => {
    expect(
      osmErrorKey(
        refused(400, {
          errors: [{ path: 'acceptShrink', message: 'acceptShrink is for a real run' }],
        }),
      ),
    ).toBe('dryRunShrink');
    expect(osmErrorKey(refused(400, { detail: 'No extract is configured for FR' }))).toBe(
      'noExtract',
    );
    expect(osmErrorKey(refused(400, { errors: [{ path: 'countryCode', message: 'bad' }] }))).toBe(
      'noExtract',
    );
  });

  it('tells a missing osmium, a missing row and a limit', () => {
    expect(osmErrorKey(refused(503, { detail: 'The osmium tool is not installed' }))).toBe(
      'osmiumMissing',
    );
    expect(osmErrorKey(refused(503))).toBe('unavailable');
    expect(osmErrorKey(refused(404))).toBe('notFound');
    expect(osmErrorKey(refused(429))).toBe('busy');
  });

  it('has none for what it does not know, or for something that is not an API refusal', () => {
    expect(osmErrorKey(refused(500))).toBeNull();
    expect(osmErrorKey(refused(409, { code: 'SOMETHING_ELSE' }))).toBeNull();
    expect(osmErrorKey(new Error('boom'))).toBeNull();
  });
});

describe('the countries table', () => {
  const run = (over: Record<string, unknown>) => ({
    countryCode: 'ES',
    dryRun: false,
    status: 'DONE',
    queuedAt: '2026-12-20T08:00:00.000Z',
    finishedAt: '2026-12-20T09:00:00.000Z',
    ...over,
  });
  const now = new Date('2026-12-20T20:00:00.000Z');
  const spain = (runs: ReturnType<typeof run>[]) =>
    countryRows(runs, now).find((row) => row.code === 'ES')!;

  it('has a row for every country with an extract, run or not', () => {
    const rows = countryRows([], now);
    expect(rows.map((row) => row.code)).toEqual([...OSM_COUNTRIES]);
    expect(rows.every((row) => row.last === null && row.waitUntil === null)).toBe(true);
  });

  it('waits 24 hours from the last real run that ended well', () => {
    const row = spain([run({})]);
    expect(row.lastReal).not.toBeNull();
    expect(row.waitUntil?.toISOString()).toBe('2026-12-21T09:00:00.000Z');
    const later = countryRows([run({})], new Date('2026-12-21T09:00:01.000Z'));
    expect(later.find((each) => each.code === 'ES')?.waitUntil).toBeNull();
  });

  it('is not held back by a dry run or a failed one, as the API counts', () => {
    expect(spain([run({ dryRun: true })]).waitUntil).toBeNull();
    expect(spain([run({ status: 'FAILED' })]).waitUntil).toBeNull();
    expect(spain([run({ status: 'QUEUED', finishedAt: null })]).waitUntil).toBeNull();
    expect(spain([run({ status: 'UNCHANGED' })]).waitUntil).not.toBeNull();
  });

  it('shows the newest run of any kind beside the last real one', () => {
    const row = spain([
      run({ finishedAt: '2026-12-19T09:00:00.000Z', queuedAt: '2026-12-19T08:00:00.000Z' }),
      run({ dryRun: true, finishedAt: '2026-12-20T10:00:00.000Z' }),
      run({ countryCode: 'MX' }),
    ]);
    expect(row.last?.dryRun).toBe(true);
    expect(row.lastReal?.finishedAt).toBe('2026-12-19T09:00:00.000Z');
  });
});

describe('a dry run’s candidate', () => {
  it('is read only when it has what the table shows', () => {
    expect(
      readCandidate({
        name: 'Sauna',
        kind: 'SAUNA',
        city: null,
        outcome: 'create',
        distanceToDuplicate: null,
      }),
    ).toEqual({
      name: 'Sauna',
      kind: 'SAUNA',
      city: null,
      outcome: 'create',
      distanceToDuplicate: null,
    });
    expect(
      readCandidate({
        name: 'Bar',
        kind: 'BAR_CLUB',
        outcome: 'duplicate',
        distanceToDuplicate: 30,
      })?.distanceToDuplicate,
    ).toBe(30);
    expect(readCandidate({ name: 'x' })).toBeNull();
    expect(readCandidate({ name: 'x', kind: 'SAUNA', outcome: 'other' })).toBeNull();
    expect(readCandidate(null)).toBeNull();
  });
});

describe('the selection line', () => {
  const ok = '{count} of {max} selected';
  const over = '{count} selected: untick {extra}, the most is {max}';

  it('counts up to the limit and warns past it', () => {
    expect(selectionText(0, 50, ok, over)).toBe('0 of 50 selected');
    expect(selectionText(50, 50, ok, over)).toBe('50 of 50 selected');
    expect(selectionText(53, 50, ok, over)).toBe('53 selected: untick 3, the most is 50');
  });
});

describe('what an edit form changed', () => {
  const shown = {
    name: 'Sauna Centro',
    type: 'SAUNA',
    lat: '40.41234',
    lng: '-3.70123',
    city: 'Madrid',
    description: 'First line\nSecond line',
    openingHours: '',
    tags: 'INDOOR\nNIGHT',
  };

  it('reads a description with CRLF line breaks as the stored one', () => {
    const same = unchangedFields({ ...shown, description: 'First line\r\nSecond line' }, shown);
    expect(same.has('description')).toBe(true);
  });

  it('reads outer spaces and line breaks in the stored value as no change', () => {
    const stored = { ...shown, description: '  First line\nSecond line\n ', city: ' Madrid ' };
    const same = unchangedFields({ ...shown, description: 'First line\r\nSecond line' }, stored);
    expect(same.has('description')).toBe(true);
    expect(same.has('city')).toBe(true);
  });

  it('reads the same tags in another order as no change, and other tags as one', () => {
    expect(unchangedFields({ ...shown, tags: 'NIGHT\nINDOOR' }, shown).has('tags')).toBe(true);
    expect(unchangedFields({ ...shown, tags: 'NIGHT\r\nINDOOR\r\n' }, shown).has('tags')).toBe(
      true,
    );
    expect(unchangedFields({ ...shown, tags: 'NIGHT' }, shown).has('tags')).toBe(false);
  });

  it('still reads a real edit as a change', () => {
    const same = unchangedFields({ ...shown, description: 'First line\nThird line' }, shown);
    expect(same.has('description')).toBe(false);
  });

  it('still reads inner spaces and an added blank line as changes', () => {
    expect(unchangedFields({ ...shown, name: 'Sauna  Centro' }, shown).has('name')).toBe(false);
    expect(
      unchangedFields({ ...shown, description: 'First line\n\nSecond line' }, shown).has(
        'description',
      ),
    ).toBe(false);
  });

  it('maps the API refusal of an empty description of a merged spot', () => {
    const error = new ApiError(400, { title: 'Bad Request', detail: 'A description is required' });
    expect(osmErrorKey(error)).toBe('descriptionNeeded');
  });

  it('names the required fields shown with a value and now empty', () => {
    expect(emptiedRequired({ ...shown, name: '  ', lat: '' }, shown)).toEqual(['name', 'lat']);
    expect(emptiedRequired({ ...shown, description: '' }, shown)).toEqual([]);
    expect(emptiedRequired({ ...shown, city: '' }, { ...shown, city: '' })).toEqual([]);
  });
});
