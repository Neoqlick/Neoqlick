import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppConfigService } from '../src/config/app-config.service.js';
import { CruisingService } from '../src/modules/cruising/cruising.service.js';
import { OsmRunError } from '../src/modules/cruising/osm/osm-error.js';
import { OsmRepository } from '../src/modules/cruising/osm/osm.repository.js';
import { OsmDataService } from '../src/modules/cruising/osm/osm-data.service.js';
import { OsmImportService } from '../src/modules/cruising/osm/osm-import.service.js';
import {
  BASE,
  COUNTRY,
  bootOsm,
  cleanOsm,
  north,
  nodeLine,
  send,
  type OsmHarness,
  type Person,
} from './osm-harness.js';

const HOUR = 60 * 60 * 1000;
const RUNS = '/admin/cruising/osm/runs';
const VENUES = '/admin/cruising/osm/venues';

const town = () => nodeLine(900, 1, BASE, { place: 'city', name: 'Montevideo' });

const flagsOf = (items: { osmId: string; flags: Record<string, unknown> }[]) =>
  Object.fromEntries(items.map((item) => [item.osmId, item.flags]));

const makeIds = (count: number) =>
  Array.from(
    { length: count },
    (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  );

describe('Cruising: the OpenStreetMap import (e2e)', () => {
  let h: OsmHarness;
  let api: ReturnType<typeof send>;
  let imports: OsmImportService;
  let word: string;
  let admin: Person;
  let member: Person;
  let lastModified = 0;

  const name = (base: string) => `${base} ${word}`;

  /** The extract the fake server hands out: one line of `osmium export` per element. */
  function serve(lines: string[]): void {
    h.downloader.content = lines.join('\n');
    // Every extract is newer than the last one, as a daily Geofabrik file would be.
    lastModified += 1;
    h.downloader.lastModified = new Date(Date.UTC(2026, 11, 1) + lastModified * HOUR);
  }

  /** Six elements: three become spots, three are left out for a reason. */
  function firstExtract(): string[] {
    return [
      town(),
      nodeLine(1, 1, north(BASE, 500), {
        amenity: 'bar',
        lgbtq: 'primary',
        name: name('Bar Uno'),
        website: 'https://baruno.example/',
        opening_hours: 'Mo-Fr 18:00-23:00',
        phone: '+598 99 000 000',
      }),
      nodeLine(2, 1, north(BASE, 600), {
        amenity: 'bar',
        lgbtq: 'primary',
        name: name('Casa'),
        building: 'house',
      }),
      nodeLine(3, 1, north(BASE, 700), { amenity: 'bar', lgbtq: 'primary' }),
      // 30 km from the only town: no city.
      nodeLine(4, 1, north(BASE, 30_000), {
        leisure: 'sauna',
        lgbtq: 'primary',
        name: name('Sauna Dos'),
      }),
      nodeLine(5, 1, north(BASE, 2000), { amenity: 'school', name: 'Escuela Uno' }),
      nodeLine(6, 1, north(BASE, 2050), {
        amenity: 'cinema',
        gay: 'yes',
        name: name('Cine Tres'),
      }),
      nodeLine(7, 1, north(BASE, 800), {
        amenity: 'restaurant',
        lgbtq: 'primary',
        name: name('Comida'),
      }),
    ];
  }

  /** Starts a run as a new admin (the start route allows 3 an hour per account) and works it. */
  async function run(
    body: Record<string, unknown> = {},
  ): Promise<{ status: string; error: string | null; summary: Record<string, unknown> | null }> {
    const who = await h.admin();
    const started = await api.post(RUNS, { countryCode: COUNTRY, ...body }, who);
    expect(started.status).toBe(202);
    await imports.tick();
    const detail = await api.get(`${RUNS}/${started.body.runId}`, who);
    expect(detail.status).toBe(200);
    return detail.body;
  }

  /** A finished real run may not be repeated within a day: move it back. */
  async function ageRuns(): Promise<void> {
    await h.prisma.cruisingOsmImportRun.updateMany({
      where: { countryCode: COUNTRY, dryRun: false },
      data: { finishedAt: new Date(Date.now() - 25 * HOUR) },
    });
  }

  const venue = (osmId: number) =>
    h.prisma.cruisingOsmVenue.findFirstOrThrow({
      where: { osmId: BigInt(osmId) },
      include: { spot: true },
    });

  const venues = () => h.prisma.cruisingOsmVenue.count({ where: { countryCode: COUNTRY } });
  const workDir = () => h.app.get(AppConfigService).osmWorkDir;

  beforeAll(async () => {
    h = await bootOsm();
    api = send(h.app);
    imports = h.app.get(OsmImportService);
    word = h.tag;
    admin = await h.admin();
    member = await h.member();
  });

  afterAll(async () => {
    await h?.close();
  });

  beforeEach(async () => {
    await cleanOsm(h.prisma, h.tag);
    h.downloader.fail = null;
    h.downloader.probes = [];
    h.downloader.downloads = 0;
    h.extractor.installed = true;
    h.extractor.failWith = null;
    h.extractor.seenFiles = [];
    h.app.get(OsmDataService).reset();
    vi.restoreAllMocks();
  });

  // ---- Who may ---------------------------------------------------------------------------

  it('keeps every admin route from members and from visitors', async () => {
    const id = '00000000-0000-4000-8000-000000000000';
    const routes: [string, string, unknown][] = [
      ['get', RUNS, undefined],
      ['get', `${RUNS}/${id}`, undefined],
      ['post', RUNS, { countryCode: COUNTRY }],
      ['get', VENUES, undefined],
      ['get', `${VENUES}/${id}`, undefined],
      ['post', `${VENUES}/${id}/resolve`, { action: 'skip' }],
      ['post', `${VENUES}/${id}/apply`, { fields: ['name'] }],
      ['post', `${VENUES}/${id}/keep`, {}],
      ['post', `${VENUES}/bulk`, { action: 'keep', ids: [id] }],
    ];
    for (const [method, path, body] of routes) {
      const call = (who?: Person) =>
        method === 'get' ? api.get(path, who) : api.post(path, body, who);
      expect((await call()).status, `${path} without a session`).toBe(401);
      expect((await call(member)).status, `${path} as a member`).toBe(403);
    }
    expect(await h.prisma.cruisingOsmImportRun.count({ where: { countryCode: COUNTRY } })).toBe(0);
  });

  // ---- Starting a run --------------------------------------------------------------------

  it('refuses a bad start with the right status', async () => {
    const start = async (body: unknown) => (await api.post(RUNS, body, await h.admin())).status;
    expect(await start({ countryCode: 'ZZ' })).toBe(400);
    expect(await start({})).toBe(400);
    // In the places list, but no extract is configured for it.
    expect(await start({ countryCode: 'FR' })).toBe(400);
    // Haiti and the Dominican Republic share one file: not importable until it is cut by country.
    expect(await start({ countryCode: 'DO' })).toBe(400);
    expect(await start({ countryCode: COUNTRY, dryRun: true, acceptShrink: true })).toBe(400);
    h.extractor.installed = false;
    expect(await start({ countryCode: COUNTRY })).toBe(503);
    expect(await h.prisma.cruisingOsmImportRun.count({ where: { countryCode: COUNTRY } })).toBe(0);
  });

  it('allows one run at a time and one real run a day, unless forced', async () => {
    const first = await api.post(RUNS, { countryCode: COUNTRY, dryRun: true }, await h.admin());
    expect(first.status).toBe(202);
    const busy = await api.post(RUNS, { countryCode: COUNTRY }, await h.admin());
    expect(busy.status).toBe(409);
    expect(busy.body.code).toBe('OSM_RUN_BUSY');
    serve(firstExtract());
    await imports.tick();

    expect((await run()).status).toBe('DONE');
    const soon = await api.post(RUNS, { countryCode: COUNTRY }, await h.admin());
    expect(soon.status).toBe(409);
    expect(soon.body.code).toBe('OSM_RUN_TOO_SOON');
    // A dry run is never held back, and the team can force a real one.
    serve(firstExtract());
    expect((await run({ dryRun: true })).status).toBe('DONE');
    expect((await run({ force: true })).status).toBe('DONE');
  });

  it('answers 404 for a run or a venue that is not there, and 400 for a bad id', async () => {
    const id = '00000000-0000-4000-8000-000000000000';
    expect((await api.get(`${RUNS}/${id}`, admin)).status).toBe(404);
    expect((await api.get(`${VENUES}/${id}`, admin)).status).toBe(404);
    expect((await api.post(`${VENUES}/${id}/keep`, {}, admin)).status).toBe(404);
    expect((await api.get(`${RUNS}/not-an-id`, admin)).status).toBe(400);
    expect((await api.get(`${VENUES}?state=NOPE`, admin)).status).toBe(400);
  });

  // ---- The job ---------------------------------------------------------------------------

  it('applies the rules: three spots, three left out, and what the spot keeps', async () => {
    serve(firstExtract());
    const result = await run();
    expect(result.status).toBe('DONE');
    expect(result.summary!['counts']).toMatchObject({
      read: 6,
      kept: 3,
      created: 3,
      skippedPrivate: 2,
      skippedKind: 1,
      duplicates: 0,
    });
    expect(await venues()).toBe(3);

    const bar = await venue(1);
    expect(bar).toMatchObject({ state: 'LINKED', origin: 'CREATED', needsCity: false });
    expect(bar.spot).toMatchObject({
      status: 'PENDING',
      type: 'BAR_CLUB',
      city: 'Montevideo',
      description: '',
      openingHours: 'Mo-Fr 18:00-23:00',
      createdById: null,
    });
    // The phone number never reached the row, the spot or the file.
    expect(JSON.stringify(bar.tags)).not.toContain('598');
    expect((bar.tags as Record<string, string>)['website']).toBe('https://baruno.example/');

    expect(await venue(4)).toMatchObject({ needsCity: true, nearSchool: false });
    expect((await venue(4)).spot).toMatchObject({ city: '', citySlug: 'other' });
    expect(await venue(6)).toMatchObject({ nearSchool: true, needsCity: false });
    expect(await h.prisma.cruisingOsmVenue.count({ where: { osmId: { in: [2n, 3n, 7n] } } })).toBe(
      0,
    );

    // Nothing is left in the work folder, and the run says what was read.
    expect(await readdir(workDir()).catch(() => [])).toEqual([]);
    const entries = await h.prisma.activityLog.findMany({
      where: { action: { startsWith: 'cruising.osm_run_' } },
    });
    expect(entries.map((entry) => entry.action).toSorted()).toEqual([
      'cruising.osm_run_finished',
      'cruising.osm_run_started',
    ]);
  });

  it('shows the queue with its filters, and one row with the spots around it', async () => {
    serve(firstExtract());
    await run();
    const all = await api.get(`${VENUES}?country=${COUNTRY}`, admin);
    expect(all.status).toBe(200);
    expect(all.body.total).toBe(3);
    const flags = flagsOf(all.body.items);
    expect(flags['4']).toMatchObject({ needsCity: true });
    expect(flags['6']).toMatchObject({ nearSchool: true });

    const needing = await api.get(`${VENUES}?country=${COUNTRY}&needsCity=true`, admin);
    expect(needing.body.items.map((item: { osmId: string }) => item.osmId)).toEqual(['4']);
    const saunas = await api.get(`${VENUES}?country=${COUNTRY}&kind=SAUNA`, admin);
    expect(saunas.body.items).toHaveLength(1);
    const none = await api.get(`${VENUES}?country=${COUNTRY}&state=DUPLICATE`, admin);
    expect(none.body.items).toHaveLength(0);

    const detail = await api.get(`${VENUES}/${(await venue(1)).id}`, admin);
    expect(detail.status).toBe(200);
    expect(detail.body.osmUrl).toBe('https://www.openstreetmap.org/node/1');
    expect(detail.body.spot.status).toBe('PENDING');
    expect(detail.body.nearbySpots.map((spot: { id: string }) => spot.id)).toContain(
      (await venue(1)).spotId,
    );
  });

  it('writes nothing on a dry run, lists what a real run would do, and then a real run works', async () => {
    serve(firstExtract());
    const dry = await run({ dryRun: true });
    expect(dry.status).toBe('DONE');
    expect(dry.summary!['counts']).toMatchObject({ created: 3, kept: 3 });
    expect(dry.summary!['candidates']).toHaveLength(3);
    expect(await venues()).toBe(0);
    expect(await h.prisma.cruisingSpot.count({ where: { name: { contains: word } } })).toBe(0);

    const real = await run();
    expect(real.status).toBe('DONE');
    expect(await venues()).toBe(3);
  });

  it('only takes a file that changed, and says UNCHANGED otherwise', async () => {
    serve(firstExtract());
    expect((await run()).status).toBe('DONE');
    await ageRuns();
    h.downloader.downloads = 0;
    const again = await run();
    expect(again.status).toBe('UNCHANGED');
    expect(h.downloader.downloads).toBe(0);
    expect(await venues()).toBe(3);
    // The row was not "seen" again either: nothing was read.
    expect(h.extractor.seenFiles).toHaveLength(1);
  });

  it('fails a run whose extract shrank, writes nothing, and takes it with acceptShrink', async () => {
    serve(firstExtract());
    await run();
    const before = await h.prisma.cruisingOsmVenue.findMany({
      where: { countryCode: COUNTRY },
      orderBy: { osmId: 'asc' },
    });
    await ageRuns();
    // One of three qualifying venues is left: below half.
    serve([town(), firstExtract()[1]!]);
    const failed = await run();
    expect(failed).toMatchObject({ status: 'FAILED', error: 'SHRUNK' });
    const after = await h.prisma.cruisingOsmVenue.findMany({
      where: { countryCode: COUNTRY },
      orderBy: { osmId: 'asc' },
    });
    expect(after).toEqual(before);
    expect(await readdir(workDir()).catch(() => [])).toEqual([]);
    // A failed run does not start the 24 hours.
    const accepted = await run({ acceptShrink: true });
    expect(accepted.status).toBe('DONE');
    expect(accepted.summary!['acceptedShrink']).toBe(true);
    expect((await venue(4)).change).toBe('GONE');
    expect((await venue(6)).change).toBe('GONE');
    expect((await venue(1)).change).toBe('NONE');
    // The spots are untouched: flagged, never removed.
    expect((await venue(4)).spot!.status).toBe('PENDING');
  });

  it('fails a run with the code of what broke, and leaves no file behind', async () => {
    serve(firstExtract());
    h.downloader.fail = new OsmRunError('DOWNLOAD');
    expect(await run()).toMatchObject({ status: 'FAILED', error: 'DOWNLOAD' });
    h.downloader.fail = null;
    h.extractor.failWith = new OsmRunError('OSMIUM');
    expect(await run()).toMatchObject({ status: 'FAILED', error: 'OSMIUM' });
    expect(await readdir(workDir()).catch(() => [])).toEqual([]);
    expect(await venues()).toBe(0);
    // A failure does not hold the country back.
    h.extractor.failWith = null;
    expect((await run()).status).toBe('DONE');
  });

  it('marks a run left running as failed at boot and clears the work folder', async () => {
    const stuck = await h.prisma.cruisingOsmImportRun.create({
      data: { countryCode: COUNTRY, status: 'RUNNING', startedAt: new Date(), dryRun: false },
    });
    await mkdir(join(workDir(), stuck.id), { recursive: true });
    await writeFile(join(workDir(), stuck.id, 'extract-0.osm.pbf'), 'half a file');
    await writeFile(join(workDir(), 'extract-9.osm.pbf'), 'a stray extract');
    // Not made by a run: it must survive.
    await writeFile(join(workDir(), 'keep-me.txt'), 'not ours');
    await mkdir(join(workDir(), 'other-folder'), { recursive: true });
    await imports.recoverAtBoot();
    const row = await h.prisma.cruisingOsmImportRun.findUniqueOrThrow({ where: { id: stuck.id } });
    expect(row).toMatchObject({ status: 'FAILED', error: 'RESTART' });
    expect(row.finishedAt).not.toBeNull();
    expect((await readdir(workDir())).toSorted()).toEqual(['keep-me.txt', 'other-folder']);
    await rm(join(workDir(), 'keep-me.txt'));
    await rm(join(workDir(), 'other-folder'), { recursive: true });
    // It does not hold the country back.
    serve(firstExtract());
    expect((await run()).status).toBe('DONE');
  });

  // ---- Updates ---------------------------------------------------------------------------

  it('applies a wheelchair change by itself and flags the rest of a newer version', async () => {
    serve(firstExtract());
    await run();
    await ageRuns();
    const lines = firstExtract();
    lines[1] = nodeLine(1, 2, north(BASE, 500), {
      amenity: 'bar',
      lgbtq: 'primary',
      name: name('Bar Uno'),
      website: 'https://baruno.example/',
      opening_hours: 'Mo-Fr 18:00-23:00',
      wheelchair: 'yes',
    });
    serve(lines);
    const accessible = await run();
    expect(accessible.summary!['counts']).toMatchObject({ updated: 1, flagged: 0 });
    let bar = await venue(1);
    expect(bar.spot!.tags).toContain('ACCESSIBLE');
    expect(bar).toMatchObject({ osmVersion: 2, change: 'NONE' });

    // A new name, a new website and new hours: all three wait for the team.
    await ageRuns();
    lines[1] = nodeLine(1, 3, north(BASE, 500), {
      amenity: 'bar',
      lgbtq: 'primary',
      name: name('Bar Renamed'),
      website: 'https://elsewhere.example/',
      opening_hours: 'Mo-Fr 20:00-23:00',
      wheelchair: 'yes',
    });
    serve(lines);
    const flagged = await run();
    expect(flagged.summary!['counts']).toMatchObject({ flagged: 1 });
    bar = await venue(1);
    expect(bar).toMatchObject({ change: 'CHANGED', incomingVersion: 3, osmVersion: 2 });
    expect(bar.spot).toMatchObject({ name: name('Bar Uno'), openingHours: 'Mo-Fr 18:00-23:00' });
    expect((bar.tags as Record<string, string>)['website']).toBe('https://baruno.example/');

    // The team takes the name and the hours; the website stays the old one.
    const taken = await api.post(`${VENUES}/${bar.id}/apply`, { fields: ['name', 'hours'] }, admin);
    expect(taken.status).toBe(200);
    bar = await venue(1);
    expect(bar).toMatchObject({ change: 'NONE', osmVersion: 3 });
    expect(bar.spot).toMatchObject({
      name: name('Bar Renamed'),
      openingHours: 'Mo-Fr 20:00-23:00',
    });
    expect((bar.tags as Record<string, string>)['website']).toBe('https://baruno.example/');
    expect((await api.post(`${VENUES}/${bar.id}/apply`, { fields: ['name'] }, admin)).status).toBe(
      409,
    );
    expect((await api.post(`${VENUES}/${bar.id}/apply`, { fields: ['nope'] }, admin)).status).toBe(
      400,
    );
    const done = await h.prisma.activityLog.findMany({
      where: { action: 'cruising.osm_change_applied' },
    });
    expect(done.length).toBeGreaterThanOrEqual(2);
  });

  it('never changes a spot the team edited, keeps a flag on request, and flags what left the map', async () => {
    serve(firstExtract());
    await run();
    const bar = await venue(1);
    const edited = await api.patch(
      `/admin/cruising/spots/${bar.spotId}`,
      { name: name('Bar Corrected') },
      admin,
    );
    expect(edited.status).toBe(204);
    await ageRuns();
    const lines = firstExtract();
    lines[1] = nodeLine(1, 2, north(BASE, 500), {
      amenity: 'bar',
      lgbtq: 'primary',
      name: name('Bar Uno'),
      website: 'https://baruno.example/',
      opening_hours: 'Mo-Fr 18:00-23:00',
      wheelchair: 'yes',
    });
    // Cine Tres is still in the file but no longer a gay venue, and Sauna Dos is gone from the file.
    lines[6] = nodeLine(6, 2, north(BASE, 2050), {
      amenity: 'cinema',
      lgbtq: 'welcome',
      name: name('Cine Tres'),
    });
    lines.splice(4, 1);
    serve(lines);
    // Two of the three leave: the team accepts that.
    expect((await run({ acceptShrink: true })).status).toBe('DONE');
    const after = await venue(1);
    expect(after.spot!.tags).not.toContain('ACCESSIBLE');
    expect(after.spot!.name).toBe(name('Bar Corrected'));
    expect(after.change).toBe('CHANGED');
    expect((await venue(4)).change).toBe('GONE');
    expect((await venue(6)).change).toBe('NO_LONGER_QUALIFIES');

    expect((await api.post(`${VENUES}/${after.id}/keep`, {}, admin)).status).toBe(200);
    expect((await venue(1)).change).toBe('NONE');
    expect((await api.post(`${VENUES}/${after.id}/keep`, {}, admin)).status).toBe(409);
    const flaggedList = await api.get(`${VENUES}?country=${COUNTRY}&change=GONE`, admin);
    expect(flaggedList.body.items).toHaveLength(1);
  });

  // ---- Duplicates ------------------------------------------------------------------------

  async function existingSpot(over: Record<string, unknown> = {}) {
    return h.prisma.cruisingSpot.create({
      data: {
        slug: `existing-${word}-${Math.random().toString(36).slice(2, 8)}`,
        name: name('Bar Uno'),
        type: 'BAR_CLUB',
        lat: north(BASE, 530).lat,
        lng: BASE.lng,
        countryCode: COUNTRY,
        city: 'Montevideo',
        citySlug: 'montevideo',
        description: 'A bar written by a member.',
        status: 'LIVE',
        tags: [],
        ...over,
      } as never,
    });
  }

  it('sets a venue next to a known spot aside as a possible duplicate, and merges only what is empty', async () => {
    const spot = await existingSpot();
    serve(firstExtract());
    const result = await run();
    expect(result.summary!['counts']).toMatchObject({ duplicates: 1, created: 2 });
    const row = await venue(1);
    expect(row).toMatchObject({ state: 'DUPLICATE', duplicateOfSpotId: spot.id, spotId: null });
    const listed = await api.get(`${VENUES}?country=${COUNTRY}&state=DUPLICATE`, admin);
    expect(listed.body.items[0].duplicateOf).toMatchObject({ id: spot.id });
    expect(listed.body.items[0].duplicateOf.distanceMeters).toBeGreaterThan(20);

    const merged = await api.post(`${VENUES}/${row.id}/resolve`, { action: 'merge' }, admin);
    expect(merged.status).toBe(200);
    const after = await venue(1);
    expect(after).toMatchObject({ state: 'LINKED', origin: 'MERGED', spotId: spot.id });
    expect(after.osmFields).toEqual(expect.arrayContaining(['hours', 'website']));
    expect(after.osmFields).not.toContain('name');
    expect(after.osmFields).not.toContain('position');
    const spotNow = await h.prisma.cruisingSpot.findUniqueOrThrow({ where: { id: spot.id } });
    expect(spotNow).toMatchObject({
      name: spot.name,
      description: 'A bar written by a member.',
      status: 'LIVE',
      openingHours: 'Mo-Fr 18:00-23:00',
    });
    expect(Number(spotNow.lat)).toBeCloseTo(Number(spot.lat), 6);
    const again = await api.post(`${VENUES}/${row.id}/resolve`, { action: 'merge' }, admin);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('OSM_NOT_DUPLICATE');
  });

  it('creates a spot from a duplicate on request, and skips one', async () => {
    await existingSpot();
    await existingSpot({ name: name('Cine Tres'), type: 'CINEMA', lat: north(BASE, 2060).lat });
    serve(firstExtract());
    await run();
    const bar = await venue(1);
    const cinema = await venue(6);
    expect(bar.state).toBe('DUPLICATE');
    expect(cinema.state).toBe('DUPLICATE');

    expect(
      (await api.post(`${VENUES}/${bar.id}/resolve`, { action: 'create' }, admin)).status,
    ).toBe(200);
    const created = await venue(1);
    expect(created).toMatchObject({ state: 'LINKED', origin: 'CREATED' });
    expect(created.spot).toMatchObject({ status: 'PENDING', description: '' });
    expect(created.spotId).not.toBe(bar.duplicateOfSpotId);

    expect(
      (await api.post(`${VENUES}/${cinema.id}/resolve`, { action: 'skip' }, admin)).status,
    ).toBe(200);
    expect((await venue(6)).state).toBe('SKIPPED');
    // A skipped venue is not created again by a later run.
    await ageRuns();
    serve(firstExtract());
    await run();
    expect((await venue(6)).state).toBe('SKIPPED');
    expect(await h.prisma.cruisingOsmVenue.count({ where: { osmId: 6n } })).toBe(1);

    expect((await api.post(`${VENUES}/${bar.id}/resolve`, { action: 'bogus' }, admin)).status).toBe(
      400,
    );
    const linked = await venue(4);
    const notDup = await api.post(`${VENUES}/${linked.id}/resolve`, { action: 'skip' }, admin);
    expect(notDup.status).toBe(409);
    expect(notDup.body.code).toBe('OSM_NOT_DUPLICATE');
  });

  it('refuses to merge into a spot removed by moderation or already linked', async () => {
    const spot = await existingSpot();
    serve(firstExtract());
    await run();
    const row = await venue(1);
    await h.prisma.cruisingSpot.update({ where: { id: spot.id }, data: { status: 'REMOVED' } });
    const removed = await api.post(`${VENUES}/${row.id}/resolve`, { action: 'merge' }, admin);
    expect(removed.status).toBe(409);
    expect(removed.body.code).toBe('SPOT_REMOVED');

    await h.prisma.cruisingSpot.update({ where: { id: spot.id }, data: { status: 'LIVE' } });
    const seed = await h.prisma.cruisingOsmImportRun.create({
      data: { countryCode: COUNTRY, status: 'DONE', dryRun: true, finishedAt: new Date() },
    });
    await h.prisma.cruisingOsmVenue.create({
      data: {
        firstRunId: seed.id,
        lastSeenRunId: seed.id,
        osmType: 'NODE',
        osmId: 55n,
        osmVersion: 1,
        osmEditedAt: new Date(),
        countryCode: COUNTRY,
        lat: BASE.lat,
        lng: BASE.lng,
        tags: { name: name('Other') },
        spotId: spot.id,
        state: 'LINKED',
        origin: 'MERGED',
        osmFields: [],
        lastSeenAt: new Date(),
      } as never,
    });
    const linked = await api.post(`${VENUES}/${row.id}/resolve`, { action: 'merge' }, admin);
    expect(linked.status).toBe(409);
    expect(linked.body.code).toBe('OSM_SPOT_LINKED');
  });

  it('does not create a spot again where moderation removed one', async () => {
    await existingSpot({ status: 'REMOVED' });
    serve(firstExtract());
    const result = await run();
    expect(result.summary!['counts']).toMatchObject({ skippedRemoved: 1, created: 2 });
    expect(await h.prisma.cruisingOsmVenue.count({ where: { osmId: 1n } })).toBe(0);
  });

  // ---- Approving -------------------------------------------------------------------------

  it('does not approve a spot with no city, and shows what the edit changes', async () => {
    serve(firstExtract());
    await run();
    const sauna = await venue(4);
    const refused = await api.post(`/admin/cruising/spots/${sauna.spotId}/approve`, {}, admin);
    expect(refused.status).toBe(409);
    const edited = await api.patch(
      `/admin/cruising/spots/${sauna.spotId}`,
      { city: 'Canelones', description: '' },
      admin,
    );
    expect(edited.status).toBe(204);
    expect((await venue(4)).needsCity).toBe(false);
    const approved = await api.post(`/admin/cruising/spots/${sauna.spotId}/approve`, {}, admin);
    expect(approved.status).toBeLessThan(300);
    const activity = await h.prisma.activityLog.findMany({
      where: { targetId: sauna.spotId!, action: { startsWith: 'cruising.' } },
    });
    expect(activity.length).toBeGreaterThan(0);
    for (const entry of activity) {
      expect(entry.details).toMatchObject({ source: 'OSM', osmType: 'NODE' });
    }
  });

  it('hides a website on request and refuses a description wipe on a member spot', async () => {
    serve(firstExtract());
    await run();
    const bar = await venue(1);
    const hidden = await api.patch(`/admin/cruising/spots/${bar.spotId}`, { website: null }, admin);
    expect(hidden.status).toBe(204);
    expect((await venue(1)).websiteHidden).toBe(true);
    const spot = await existingSpot({ name: name('Member bar') });
    expect(
      (await api.patch(`/admin/cruising/spots/${spot.id}`, { website: null }, admin)).status,
    ).toBe(400);
    expect(
      (await api.patch(`/admin/cruising/spots/${spot.id}`, { description: '' }, admin)).status,
    ).toBe(400);
  });

  it('decides many at once: at most 50, one approval per spot, and says why the rest are not', async () => {
    const duplicate = await existingSpot({ name: name('Bar Uno'), type: 'BAR_CLUB' });
    expect(duplicate.id).toBeTruthy();
    serve([
      ...firstExtract(),
      nodeLine(8, 1, north(BASE, 900), {
        amenity: 'bar',
        lgbtq: 'primary',
        name: name('Bar Ocho'),
      }),
    ]);
    await run();
    const ids = {
      duplicate: (await venue(1)).id,
      noCity: (await venue(4)).id,
      school: (await venue(6)).id,
      good: (await venue(8)).id,
    };
    const approve = vi.spyOn(CruisingService.prototype, 'approveSpot');
    const result = await api.post(
      `${VENUES}/bulk`,
      { action: 'approve', ids: [ids.duplicate, ids.noCity, ids.school, ids.good, ids.good] },
      admin,
    );
    expect(result.status).toBe(200);
    expect(result.body.done).toEqual([ids.good]);
    expect(result.body.refused).toEqual(
      expect.arrayContaining([
        { id: ids.duplicate, reason: 'DUPLICATE' },
        { id: ids.noCity, reason: 'NEEDS_CITY' },
        { id: ids.school, reason: 'NEAR_SCHOOL' },
      ]),
    );
    expect(approve).toHaveBeenCalledTimes(1);
    expect((await venue(8)).spot!.status).toBe('LIVE');
    expect((await venue(4)).spot!.status).toBe('PENDING');

    // A second time: it is not pending any more.
    const again = await api.post(`${VENUES}/bulk`, { action: 'approve', ids: [ids.good] }, admin);
    expect(again.body).toEqual({ done: [], refused: [{ id: ids.good, reason: 'NOT_PENDING' }] });
    const entries = await h.prisma.activityLog.count({ where: { action: 'cruising.osm_bulk' } });
    expect(entries).toBe(2);
  });

  it('rejects in bulk with a reason, and keeps flagged rows', async () => {
    serve(firstExtract());
    await run();
    const ids = [(await venue(1)).id, (await venue(4)).id];
    const noReason = await api.post(`${VENUES}/bulk`, { action: 'reject', ids }, admin);
    expect(noReason.status).toBe(400);
    const rejected = await api.post(
      `${VENUES}/bulk`,
      { action: 'reject', ids, reason: 'Closed down' },
      admin,
    );
    // The sauna has no city: flags keep a row out of bulk, whatever the action.
    expect(rejected.body.done).toEqual([ids[0]]);
    expect(rejected.body.refused).toEqual([{ id: ids[1], reason: 'NEEDS_CITY' }]);
    expect((await venue(1)).spot!.status).toBe('REJECTED');
    const nothing = await api.post(`${VENUES}/bulk`, { action: 'keep', ids: [ids[0]!] }, admin);
    expect(nothing.body.refused).toEqual([{ id: ids[0], reason: 'NOT_PENDING' }]);
  });

  it('limits a bulk request to 50 ids and to uuids', async () => {
    expect((await api.post(`${VENUES}/bulk`, { action: 'approve', ids: [] }, admin)).status).toBe(
      400,
    );
    expect(
      (await api.post(`${VENUES}/bulk`, { action: 'approve', ids: makeIds(51) }, admin)).status,
    ).toBe(400);
    expect(
      (await api.post(`${VENUES}/bulk`, { action: 'approve', ids: ['nope'] }, admin)).status,
    ).toBe(400);
    const fifty = await api.post(`${VENUES}/bulk`, { action: 'keep', ids: makeIds(50) }, admin);
    expect(fifty.status).toBe(200);
    expect(fifty.body.refused).toHaveLength(50);
  });

  // ---- The public file -------------------------------------------------------------------

  it('serves the ODbL file: an empty one with 200, then only what OSM gave', async () => {
    const empty = await api.get('/cruising/osm/data');
    expect(empty.status).toBe(200);
    expect(empty.headers['cache-control']).toBe('public, max-age=3600');
    expect(empty.headers['content-type']).toContain('application/geo+json');
    const parsed = JSON.parse(empty.text);
    expect(parsed).toMatchObject({
      type: 'FeatureCollection',
      license: 'https://opendatacommons.org/licenses/odbl/1-0/',
      attribution: '© OpenStreetMap contributors',
      features: [],
    });

    // A created spot is in the file once it is live; a member's spot with a merge is there with
    // only the fields the merge took, and with no position of its own.
    const memberSpot = await existingSpot();
    serve(firstExtract());
    await run();
    const created = await venue(4);
    await h.prisma.cruisingOsmVenue.update({
      where: { id: created.id },
      data: { needsCity: false },
    });
    await h.prisma.cruisingSpot.update({
      where: { id: created.spotId! },
      data: { status: 'LIVE' },
    });
    const dup = await venue(1);
    await api.post(`${VENUES}/${dup.id}/resolve`, { action: 'merge' }, admin);
    h.app.get(OsmDataService).reset();

    const file = JSON.parse((await api.get('/cruising/osm/data')).text);
    expect(file.features).toHaveLength(2);
    const sauna = file.features.find(
      (f: { properties: { osm_id: string } }) => f.properties.osm_id === '4',
    );
    expect(sauna.geometry.type).toBe('Point');
    expect(sauna.properties).toMatchObject({
      osm_type: 'node',
      kind: 'SAUNA',
      name: name('Sauna Dos'),
    });
    const merged = file.features.find(
      (f: { properties: { osm_id: string } }) => f.properties.osm_id === '1',
    );
    expect(merged.geometry).toBeNull();
    expect(merged.properties).toMatchObject({
      osm_url: 'https://www.openstreetmap.org/node/1',
      opening_hours: 'Mo-Fr 18:00-23:00',
      website: 'https://baruno.example/',
    });
    expect(Object.keys(merged.properties).toSorted()).toEqual([
      'opening_hours',
      'osm_id',
      'osm_type',
      'osm_url',
      'osm_version',
      'website',
    ]);
    expect(JSON.stringify(file)).not.toContain(memberSpot.slug);
    expect(JSON.stringify(file)).not.toContain('A bar written by a member');
    expect(JSON.stringify(file)).not.toContain('598');
  });

  it('publishes only the wheelchair tag of a merged spot, never the members tags', async () => {
    const mine = await existingSpot({
      name: name('Bar Ocho'),
      lat: north(BASE, 920).lat,
      tags: ['INDOOR', 'DARKROOM'],
    });
    serve([
      town(),
      nodeLine(8, 1, north(BASE, 900), {
        amenity: 'bar',
        lgbtq: 'primary',
        name: name('Bar Ocho'),
        wheelchair: 'yes',
      }),
    ]);
    await run();
    const row = await venue(8);
    expect(row.state).toBe('DUPLICATE');
    await api.post(`${VENUES}/${row.id}/resolve`, { action: 'merge' }, admin);
    const spot = await h.prisma.cruisingSpot.findUniqueOrThrow({ where: { id: mine.id } });
    expect(spot.tags).toEqual(expect.arrayContaining(['INDOOR', 'DARKROOM', 'ACCESSIBLE']));
    h.app.get(OsmDataService).reset();
    const file = JSON.parse((await api.get('/cruising/osm/data')).text);
    expect(file.features).toHaveLength(1);
    expect(file.features[0].geometry).toBeNull();
    expect(file.features[0].properties).toMatchObject({ osm_id: '8', wheelchair: 'yes' });
    expect(file.features[0].properties).not.toHaveProperty('tags');
    expect(JSON.stringify(file)).not.toContain('DARKROOM');
  });

  it('puts the OSM link of an imported spot on its public page', async () => {
    serve(firstExtract());
    await run();
    const bar = await venue(1);
    await h.prisma.cruisingSpot.update({ where: { id: bar.spotId! }, data: { status: 'LIVE' } });
    const page = await api.get(`/cruising/spots/${bar.spot!.slug}`, member);
    expect(page.status).toBe(200);
    expect(page.body.osm).toMatchObject({
      type: 'node',
      url: 'https://www.openstreetmap.org/node/1',
      website: 'https://baruno.example/',
    });
    await h.prisma.cruisingOsmVenue.update({
      where: { id: bar.id },
      data: { websiteHidden: true },
    });
    expect(
      (await api.get(`/cruising/spots/${bar.spot!.slug}`, member)).body.osm.website,
    ).toBeNull();
  });

  it('does not hand the file to a run that is not an import', async () => {
    // The public file is only the venues of this table: a plain spot is never in it.
    await existingSpot();
    h.app.get(OsmDataService).reset();
    const file = JSON.parse((await api.get('/cruising/osm/data')).text);
    expect(file.features).toEqual([]);
  });
  // ---- What reaches the public pages and the file --------------------------------------------

  const spotPage = async (slug: string) => (await api.get(`/cruising/spots/${slug}`, member)).body;
  const dataFile = async () => {
    h.app.get(OsmDataService).reset();
    // The route is limited to 10 a minute: most checks read the file the route serves directly.
    return JSON.parse(await h.app.get(OsmDataService).file());
  };

  it('never shows a website that appeared after a merge that did not fill one', async () => {
    const mine = await existingSpot();
    const lines = firstExtract();
    lines[1] = nodeLine(1, 1, north(BASE, 500), {
      amenity: 'bar',
      lgbtq: 'primary',
      name: name('Bar Uno'),
      opening_hours: 'Mo-Fr 18:00-23:00',
    });
    serve(lines);
    await run();
    const row = await venue(1);
    await api.post(`${VENUES}/${row.id}/resolve`, { action: 'merge' }, admin);
    expect((await venue(1)).osmFields).not.toContain('website');
    // Even a website that got into the row's tags is not shown while the merge did not take one.
    const stored = await venue(1);
    await h.prisma.cruisingOsmVenue.update({
      where: { id: stored.id },
      data: { tags: { ...(stored.tags as object), website: 'https://stray.example/' } },
    });
    expect((await spotPage(mine.slug)).osm.website).toBeNull();
    await h.prisma.cruisingOsmVenue.update({
      where: { id: stored.id },
      data: { tags: stored.tags as object },
    });

    await ageRuns();
    lines[1] = nodeLine(1, 2, north(BASE, 500), {
      amenity: 'bar',
      lgbtq: 'primary',
      name: name('Bar Uno'),
      opening_hours: 'Mo-Fr 18:00-23:00',
      website: 'https://unreviewed.example/',
    });
    serve(lines);
    await run();
    const after = await venue(1);
    expect(after.osmVersion).toBe(2);
    expect((after.tags as Record<string, string>)['website']).toBeUndefined();
    expect((await spotPage(mine.slug)).osm.website).toBeNull();
    expect(JSON.stringify(await dataFile())).not.toContain('unreviewed');
  });

  it('keeps the website of a rejected spot as it was when the spot is approved later', async () => {
    const lines = firstExtract();
    lines[1] = nodeLine(1, 1, north(BASE, 500), {
      amenity: 'bar',
      lgbtq: 'primary',
      name: name('Bar Uno'),
    });
    serve(lines);
    await run();
    const bar = await venue(1);
    const rejected = await api.post(
      `/admin/cruising/spots/${bar.spotId}/reject`,
      { reason: 'Not now' },
      admin,
    );
    expect(rejected.status).toBeLessThan(300);

    await ageRuns();
    lines[1] = nodeLine(1, 2, north(BASE, 500), {
      amenity: 'bar',
      lgbtq: 'primary',
      name: name('Bar Uno'),
      website: 'https://unreviewed.example/',
    });
    serve(lines);
    await run();
    expect((await venue(1)).osmVersion).toBe(2);
    expect(((await venue(1)).tags as Record<string, string>)['website']).toBeUndefined();
    const approved = await api.post(`/admin/cruising/spots/${bar.spotId}/approve`, {}, admin);
    expect(approved.status).toBeLessThan(300);
    expect((await spotPage(bar.spot!.slug)).osm.website).toBeNull();
    expect(JSON.stringify(await dataFile())).not.toContain('unreviewed');
  });

  it('applies a flagged move to the new point, and the same version is then only seen', async () => {
    serve(firstExtract());
    await run();
    await ageRuns();
    const lines = firstExtract();
    const moved = north(BASE, 526);
    lines[1] = nodeLine(1, 2, moved, {
      amenity: 'bar',
      lgbtq: 'primary',
      name: name('Bar Uno'),
      website: 'https://baruno.example/',
      opening_hours: 'Mo-Fr 18:00-23:00',
      phone: '+598 99 000 000',
    });
    serve(lines);
    const flagged = await run();
    expect(flagged.summary!['counts']).toMatchObject({ flagged: 1, updated: 0 });
    const waiting = await venue(1);
    expect(waiting.change).toBe('CHANGED');
    expect(Number(waiting.incomingLat)).toBeCloseTo(moved.lat, 5);
    // Not moved yet: the spot and the row are where the team approved them.
    expect(Number(waiting.spot!.lat)).toBeCloseTo(north(BASE, 500).lat, 5);

    const taken = await api.post(`${VENUES}/${waiting.id}/apply`, { fields: ['position'] }, admin);
    expect(taken.status).toBe(200);
    const after = await venue(1);
    expect(Number(after.spot!.lat)).toBeCloseTo(moved.lat, 5);
    expect(Number(after.anchorLat)).toBeCloseTo(moved.lat, 5);
    expect(Number(after.lat)).toBeCloseTo(moved.lat, 5);
    expect(after).toMatchObject({ change: 'NONE', incomingLat: null, osmVersion: 2 });

    await ageRuns();
    serve(lines);
    const again = await run();
    expect(again.summary!['counts']).toMatchObject({ flagged: 0, updated: 0 });
    expect(Number((await venue(1)).spot!.lat)).toBeCloseTo(moved.lat, 5);
  });

  it('publishes only what OSM gave and the spot still has', async () => {
    // A created spot: the team adds a tag, renames it and moves its pin.
    serve([
      town(),
      nodeLine(8, 1, north(BASE, 900), {
        amenity: 'bar',
        lgbtq: 'primary',
        name: name('Bar Ocho'),
        wheelchair: 'yes',
        opening_hours: 'Mo-Fr 18:00-23:00',
      }),
    ]);
    await run();
    const created = await venue(8);
    await h.prisma.cruisingSpot.update({
      where: { id: created.spotId! },
      data: { status: 'LIVE' },
    });
    let file = await dataFile();
    expect(file.features[0].properties).toMatchObject({
      name: name('Bar Ocho'),
      kind: 'BAR_CLUB',
      wheelchair: 'yes',
      opening_hours: 'Mo-Fr 18:00-23:00',
    });
    expect(file.features[0].geometry.type).toBe('Point');

    await h.prisma.cruisingSpot.update({
      where: { id: created.spotId! },
      data: {
        tags: ['INDOOR', 'ACCESSIBLE', 'DARKROOM', 'GLORY_HOLES'],
        name: name('Bar Renamed'),
        openingHours: 'Mo-Su 10:00-12:00',
        lat: north(BASE, 905).lat,
      },
    });
    file = await dataFile();
    expect(file.features[0].properties).toMatchObject({ osm_id: '8', wheelchair: 'yes' });
    expect(Object.keys(file.features[0].properties).toSorted()).toEqual([
      'city',
      'kind',
      'osm_id',
      'osm_type',
      'osm_url',
      'osm_version',
      'wheelchair',
    ]);
    expect(file.features[0].geometry).toBeNull();
    expect(JSON.stringify(file)).not.toContain('DARKROOM');
    expect(JSON.stringify(file)).not.toContain('GLORY');

    // The team removes the tag: it is no longer OSM's to claim either.
    await h.prisma.cruisingSpot.update({
      where: { id: created.spotId! },
      data: { tags: ['INDOOR'] },
    });
    expect((await dataFile()).features[0].properties).not.toHaveProperty('wheelchair');
  });

  it('publishes a merged hours field only while it is what the merge wrote', async () => {
    const mine = await existingSpot();
    serve(firstExtract());
    await run();
    await api.post(`${VENUES}/${(await venue(1)).id}/resolve`, { action: 'merge' }, admin);
    expect((await dataFile()).features[0].properties).toHaveProperty('opening_hours');
    await h.prisma.cruisingSpot.update({
      where: { id: mine.id },
      data: { openingHours: 'Mo-Su 10:00-12:00' },
    });
    const properties = (await dataFile()).features[0].properties;
    expect(properties).not.toHaveProperty('opening_hours');
    expect(properties.website).toBe('https://baruno.example/');
  });

  // ---- Races and limits ----------------------------------------------------------------------

  it('does not write over a team edit that commits while a run waits for the spot', async () => {
    serve(firstExtract());
    await run();
    await ageRuns();
    const bar = await venue(1);
    const lines = firstExtract();
    lines[1] = nodeLine(1, 2, north(BASE, 500), {
      amenity: 'bar',
      lgbtq: 'primary',
      name: name('Bar Uno'),
      website: 'https://baruno.example/',
      opening_hours: 'Mo-Fr 18:00-23:00',
      wheelchair: 'yes',
    });
    serve(lines);
    expect((await api.post(RUNS, { countryCode: COUNTRY }, await h.admin())).status).toBe(202);

    // The team's edit holds the spot row, and commits only when the run is waiting behind it.
    let release!: () => void;
    let locked!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const held = new Promise<void>((resolve) => (locked = resolve));
    const team = h.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM cruising_spots WHERE id = ${bar.spotId}::uuid FOR UPDATE`;
      locked();
      await gate;
      await tx.cruisingSpot.update({
        where: { id: bar.spotId! },
        data: { tags: ['INDOOR', 'DARKROOM'] },
      });
    });
    await held;
    const job = imports.tick();
    let waiting = 0;
    for (let attempt = 0; attempt < 1000 && waiting === 0; attempt += 1) {
      const rows = await h.prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      waiting = rows[0]!.n;
      if (waiting === 0) await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(waiting).toBeGreaterThan(0);
    release();
    await team;
    await job;

    const after = await venue(1);
    // The run saw the edited spot: it flagged the change and left the team's tags alone.
    expect(after.spot!.tags).toEqual(['INDOOR', 'DARKROOM']);
    expect(after.change).toBe('CHANGED');
  });

  it('lets only one run be queued or running, even when the check is raced', async () => {
    const [first, second] = await Promise.all([
      api.post(RUNS, { countryCode: COUNTRY, dryRun: true }, await h.admin()),
      api.post(RUNS, { countryCode: COUNTRY, dryRun: true }, await h.admin()),
    ]);
    expect([first.status, second.status].toSorted()).toEqual([202, 409]);
    const busy = first.status === 409 ? first : second;
    expect(busy.body.code).toBe('OSM_RUN_BUSY');

    // The check before the insert passes (a stale answer): the database still refuses.
    vi.spyOn(OsmRepository.prototype, 'busy').mockResolvedValue(false);
    const raced = await api.post(RUNS, { countryCode: COUNTRY, dryRun: true }, await h.admin());
    expect(raced.status).toBe(409);
    expect(raced.body.code).toBe('OSM_RUN_BUSY');
    expect(await h.prisma.cruisingOsmImportRun.count({ where: { countryCode: COUNTRY } })).toBe(1);
  });

  it('asks for no description on a created spot only, never on a merged one', async () => {
    const mine = await existingSpot();
    serve(firstExtract());
    await run();
    await api.post(`${VENUES}/${(await venue(1)).id}/resolve`, { action: 'merge' }, admin);
    const merged = await api.patch(`/admin/cruising/spots/${mine.id}`, { description: '' }, admin);
    expect(merged.status).toBe(400);
    const created = await venue(4);
    const ok = await api.patch(
      `/admin/cruising/spots/${created.spotId}`,
      { description: '' },
      admin,
    );
    expect(ok.status).toBe(204);
  });
});
