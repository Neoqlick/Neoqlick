import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { pageToSkipTake, paginate } from '../../../common/types/paginated.js';
import { readDiskSpace } from '../../../common/disk-space.js';
import type { AuthUser } from '../../../common/types/auth-user.js';
import { AppConfigService } from '../../../config/app-config.service.js';
import { Prisma, type CruisingOsmImportRun } from '../../../generated/prisma/client.js';
import { ActivityService, type ActivityActor } from '../../activity/activity.service.js';
import {
  boxAround,
  citySlugOf,
  isUniqueViolation,
  spotSlugBase,
  uniqueSlug,
} from '../cruising.rules.js';
import { spotTimeZone } from '../cruising-insights.rules.js';
import {
  OSM_COUNTRY_FILES,
  OSM_DRY_RUN_CANDIDATES,
  OSM_MATCH_METERS,
  OSM_RERUN_WAIT_MS,
  OSM_RUN_STUCK_MS,
  OSM_RUN_TIMEOUT_MS,
} from './osm.constants.js';
import {
  CREATED_FIELDS,
  appliedHash,
  candidateFields,
  candidateSpotTags,
  classify,
  decideUpdate,
  isNearSchool,
  isShrunk,
  matchingSpots,
  osmKey,
  requiredDownloadBytes,
  runTooSoon,
  withAcceptedWebsite,
  type MappedFields,
  type OsmBox,
  type OsmCandidate,
  type OsmElement,
  type OsmField,
  type OsmTown,
  type UpdateVenue,
} from './osm.rules.js';
import { OsmRunError, type OsmRunErrorCode } from './osm-error.js';
import { OsmExtractor } from './osm-extract.js';
import { OsmDownloader, type OsmProbe } from './osm-fetch.js';
import { OsmRepository, type VenueWithSpot } from './osm.repository.js';
import type { RunsQuery, StartRunInput } from './osm.schemas.js';

/** The system actor of what a run does by itself. */
export const OSM_ACTOR: ActivityActor = { id: null, name: 'Neoqlick OSM import' };

interface FileSummary {
  path: string;
  extractAt: string | null;
  qualifying: number;
}

export interface RunCounts {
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
}

interface RunSummary {
  options?: { force: boolean; acceptShrink: boolean };
  files?: FileSummary[];
  counts?: RunCounts;
  candidates?: Record<string, unknown>[];
  acceptedShrink?: boolean;
}

function emptyCounts(): RunCounts {
  return {
    read: 0,
    kept: 0,
    created: 0,
    duplicates: 0,
    updated: 0,
    flagged: 0,
    skippedKind: 0,
    skippedPrivate: 0,
    skippedName: 0,
    skippedRemoved: 0,
    skippedHours: 0,
  };
}

function summaryOf(run: { summary: unknown }): RunSummary {
  return run.summary && typeof run.summary === 'object' ? (run.summary as RunSummary) : {};
}

/** The shape of a run for the admin routes. */
export function runView(run: CruisingOsmImportRun) {
  return {
    id: run.id,
    countryCode: run.countryCode,
    dryRun: run.dryRun,
    status: run.status,
    startedById: run.startedById,
    queuedAt: run.queuedAt.toISOString(),
    startedAt: run.startedAt?.toISOString() ?? null,
    finishedAt: run.finishedAt?.toISOString() ?? null,
    extractAt: run.extractAt?.toISOString() ?? null,
    summary: run.summary,
    error: run.error,
  };
}

/** What `website` of a venue's stored tags is (the checked one). */
export function websiteOfTags(tags: unknown): string | null {
  const value = (tags as Record<string, unknown> | null)?.['website'];
  return typeof value === 'string' && value !== '' ? value : null;
}

/** The spot fields as they are now, in the shape the update rules compare. */
export function spotFields(
  spot: VenueWithSpot['spot'] & object,
  venue: Pick<VenueWithSpot, 'tags' | 'websiteHidden'>,
): MappedFields {
  return {
    name: spot.name,
    type: spot.type,
    city: spot.city,
    lat: Number(spot.lat),
    lng: Number(spot.lng),
    hours: spot.openingHours,
    website: venue.websiteHidden ? null : websiteOfTags(venue.tags),
    tags: spot.tags,
  };
}

export function updateVenueOf(venue: VenueWithSpot): UpdateVenue {
  return {
    osmVersion: venue.osmVersion,
    tags: venue.tags as Record<string, string>,
    lat: Number(venue.lat),
    lng: Number(venue.lng),
    merged: venue.origin === 'MERGED',
    osmFields: venue.osmFields as OsmField[],
    anchor:
      venue.anchorLat !== null && venue.anchorLng !== null
        ? { lat: Number(venue.anchorLat), lng: Number(venue.anchorLng) }
        : null,
    appliedHash: venue.appliedHash,
    change: venue.change,
    incomingVersion: venue.incomingVersion,
  };
}

const RUN_FOLDER = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether an entry of the work folder is something a run leaves behind. */
export function isRunLeftover(name: string): boolean {
  return RUN_FOLDER.test(name) || name.startsWith('extract-');
}

/** The OpenStreetMap import: the runs, the extract job and the writes it makes. */
@Injectable()
export class OsmImportService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(OsmImportService.name);
  private timer: NodeJS.Timeout | undefined;
  private working = false;

  constructor(
    private readonly repository: OsmRepository,
    private readonly config: AppConfigService,
    private readonly activity: ActivityService,
    private readonly downloader: OsmDownloader,
    private readonly extractor: OsmExtractor,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.isTest) return;
    void this.recoverAtBoot();
    this.timer = setInterval(() => void this.tick(), 60_000);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** A run still RUNNING when the API boots lost its process: FAILED, and no stray extract stays. */
  async recoverAtBoot(now = new Date()): Promise<void> {
    await this.repository.failRunning('RESTART', now, null);
    await this.removeStrays();
  }

  private async removeStrays(): Promise<void> {
    const dir = this.config.osmWorkDir;
    try {
      // Only what a run makes: a folder named by the run's id, and an extract file. Anything else in
      // the folder is not ours to delete.
      for (const name of await readdir(dir)) {
        if (isRunLeftover(name)) await rm(join(dir, name), { recursive: true, force: true });
      }
    } catch {
      // No work folder yet: nothing to remove.
    }
  }

  // ---- The admin routes ----------------------------------------------------------------------

  async startRun(
    actor: AuthUser,
    input: StartRunInput,
    now = new Date(),
  ): Promise<{ runId: string }> {
    if (!OSM_COUNTRY_FILES[input.countryCode]) {
      throw new BadRequestException(`No extract is configured for ${input.countryCode}`);
    }
    if (!(await this.extractor.available())) {
      throw new ServiceUnavailableException('The osmium tool is not installed');
    }
    if (await this.repository.busy()) {
      throw new ConflictException({
        detail: 'An import run is already queued or running',
        code: 'OSM_RUN_BUSY',
      });
    }
    if (!input.dryRun && !input.force) {
      const last = await this.repository.lastFinishedAt(input.countryCode);
      if (runTooSoon(last, now, OSM_RERUN_WAIT_MS)) {
        throw new ConflictException({
          detail: 'This country was imported in the last 24 hours',
          code: 'OSM_RUN_TOO_SOON',
        });
      }
    }
    // The database allows one queued or running run at a time: the check above can lose a race.
    const run = await this.repository
      .createRun({
        countryCode: input.countryCode,
        dryRun: input.dryRun,
        startedById: actor.id,
        queuedAt: now,
        summary: { options: { force: input.force, acceptShrink: input.acceptShrink } },
      })
      .catch((error: unknown) => {
        if (isUniqueViolation(error)) {
          throw new ConflictException({
            detail: 'An import run is already queued or running',
            code: 'OSM_RUN_BUSY',
          });
        }
        throw error;
      });
    await this.activity.record(actor, {
      action: 'cruising.osm_run_started',
      targetId: run.id,
      targetLabel: input.countryCode,
      details: {
        countryCode: input.countryCode,
        dryRun: input.dryRun,
        force: input.force,
        acceptShrink: input.acceptShrink,
      },
    });
    return { runId: run.id };
  }

  async listRuns(query: RunsQuery) {
    const { skip, take } = pageToSkipTake(query.page, query.pageSize);
    const { items, total } = await this.repository.listRuns(skip, take);
    return paginate(items.map(runView), total, query.page, query.pageSize);
  }

  async getRun(id: string) {
    const run = await this.repository.findRun(id);
    if (!run) throw new NotFoundException('Run not found');
    return runView(run);
  }

  // ---- The job -------------------------------------------------------------------------------

  /** Once a minute: mark a hung run failed, then take the oldest queued run (one at a time). */
  async tick(now = new Date()): Promise<void> {
    if (this.working) return;
    this.working = true;
    try {
      await this.repository.failRunning('TIMEOUT', now, new Date(now.getTime() - OSM_RUN_STUCK_MS));
      const run = await this.repository.claimNextRun(now);
      if (run) await this.execute(run);
    } catch (error) {
      this.logger.error('OSM import tick failed', error instanceof Error ? error.stack : error);
    } finally {
      this.working = false;
    }
  }

  private async execute(run: CruisingOsmImportRun): Promise<void> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), OSM_RUN_TIMEOUT_MS);
    const dir = join(this.config.osmWorkDir, run.id);
    let code: OsmRunErrorCode | null = null;
    let outcome: Awaited<ReturnType<OsmImportService['process']>> | null = null;
    try {
      outcome = await this.process(run, dir, controller.signal);
    } catch (error) {
      code =
        controller.signal.aborted && !(error instanceof OsmRunError && error.code === 'SHRUNK')
          ? 'TIMEOUT'
          : error instanceof OsmRunError
            ? error.code
            : 'INTERNAL';
      // The detail stays in the log (counts and ids, never a path in the run's row).
      this.logger.warn(`OSM run ${run.id} (${run.countryCode}) failed: ${code}`);
      if (!(error instanceof OsmRunError)) {
        this.logger.error('OSM run error', error instanceof Error ? error.stack : error);
      }
    } finally {
      clearTimeout(timeout);
      await rm(dir, { recursive: true, force: true });
    }
    const finishedAt = new Date();
    if (outcome) {
      await this.repository.finishRun(run.id, {
        status: outcome.status,
        finishedAt,
        extractAt: outcome.extractAt,
        summary: outcome.summary as unknown as Prisma.InputJsonValue,
      });
    } else {
      await this.repository.finishRun(run.id, { status: 'FAILED', finishedAt, error: code });
    }
    await this.activity.record(OSM_ACTOR, {
      action: 'cruising.osm_run_finished',
      targetId: run.id,
      targetLabel: run.countryCode,
      details: {
        status: outcome?.status ?? 'FAILED',
        dryRun: run.dryRun,
        ...(code ? { error: code } : {}),
        ...(outcome?.summary.counts ? { counts: outcome.summary.counts } : {}),
      },
    });
  }

  private async process(
    run: CruisingOsmImportRun,
    dir: string,
    signal: AbortSignal,
  ): Promise<{ status: 'DONE' | 'UNCHANGED'; extractAt: Date | null; summary: RunSummary }> {
    const files = OSM_COUNTRY_FILES[run.countryCode];
    if (!files) throw new OsmRunError('DOWNLOAD', 'country');
    const options = summaryOf(run).options ?? { force: false, acceptShrink: false };
    const previous = await this.repository.lastDoneRun(run.countryCode);
    const previousFiles = new Map(
      (summaryOf(previous ?? { summary: null }).files ?? []).map((f) => [f.path, f]),
    );

    const probes: OsmProbe[] = [];
    for (const path of files) {
      const since = options.force ? null : dateOf(previousFiles.get(path)?.extractAt ?? null);
      probes.push(await this.downloader.probe(path, since, signal));
    }
    const extractAt = latest(probes.map((probe) => probe.lastModified));
    if (!probes.some((probe) => probe.changed)) {
      return { status: 'UNCHANGED', extractAt, summary: { options } };
    }

    await mkdir(dir, { recursive: true, mode: 0o700 });
    const towns: OsmTown[] = [];
    const schools: OsmBox[] = [];
    const retained = new Map<string, OsmElement>();
    const fileSummaries: FileSummary[] = [];
    for (const [index, path] of files.entries()) {
      const probe = probes[index]!;
      await this.checkDisk(probe);
      const file = join(dir, `extract-${index}.osm.pbf`);
      await this.downloader.download(probe, file, signal);
      let qualifying = 0;
      for await (const element of this.extractor.elements(file, signal)) {
        collect(element, towns, schools, retained);
        if (hasVenueKey(element) && classify(element, []).ok) qualifying += 1;
      }
      await rm(file, { force: true });
      fileSummaries.push({
        path,
        extractAt: probe.lastModified?.toISOString() ?? null,
        qualifying,
      });
    }

    // The shrink rule runs before any write: a failing run changes nothing.
    const now: Record<string, number> = {};
    for (const file of fileSummaries) now[file.path] = file.qualifying;
    const was: Record<string, number> = {};
    for (const [path, file] of previousFiles) was[path] = file.qualifying;
    const shrunk = isShrunk(now, previous ? was : null);
    if (shrunk && !options.acceptShrink) throw new OsmRunError('SHRUNK');

    const summary = await this.reconcile(run, retained, towns, schools);
    summary.options = options;
    summary.files = fileSummaries;
    if (shrunk) summary.acceptedShrink = true;
    return { status: 'DONE', extractAt, summary };
  }

  private async checkDisk(probe: OsmProbe): Promise<void> {
    const dir = this.config.osmWorkDir;
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const disk = await readDiskSpace(dir, this.config.disk);
    if (disk.freeBytes - requiredDownloadBytes(probe.contentLength) < disk.lowBytes)
      throw new OsmRunError('DISK');
  }

  // ---- Reconciling ---------------------------------------------------------------------------

  private async reconcile(
    run: CruisingOsmImportRun,
    retained: Map<string, OsmElement>,
    towns: OsmTown[],
    schools: OsmBox[],
  ): Promise<RunSummary> {
    const counts = emptyCounts();
    const dry = run.dryRun;
    const now = new Date();
    const candidates: OsmCandidate[] = [];
    const present = new Set<string>();
    for (const element of retained.values()) {
      if (!hasVenueKey(element)) continue;
      counts.read += 1;
      present.add(osmKey(element.type, element.id));
      const result = classify(element, towns);
      if (!result.ok) {
        if (result.reason === 'skippedKind') counts.skippedKind += 1;
        else if (result.reason === 'skippedPrivate') counts.skippedPrivate += 1;
        else if (result.reason === 'skippedName') counts.skippedName += 1;
        continue;
      }
      counts.kept += 1;
      if (result.candidate.hoursRejected) counts.skippedHours += 1;
      candidates.push(result.candidate);
    }

    const rows = await this.repository.venuesOfCountry(run.countryCode);
    const byKey = new Map(rows.map((row) => [osmKey(row.osmType, row.osmId), row]));
    const qualifying = new Set<string>();
    const seen: string[] = [];
    const preview: Record<string, unknown>[] = [];
    const createdSpots = new Set<string>();
    const takenSlugs = new Set<string>();

    for (const candidate of candidates) {
      const key = osmKey(candidate.type, candidate.id);
      qualifying.add(key);
      const row = byKey.get(key);
      if (row) {
        const outcome = await this.reconcileKnown(row, candidate, run, now, dry);
        if (outcome === 'seen') seen.push(row.id);
        else if (outcome === 'updated') counts.updated += 1;
        else if (outcome === 'flagged') counts.flagged += 1;
        continue;
      }
      await this.reconcileNew(candidate, run, now, dry, {
        counts,
        schools,
        createdSpots,
        takenSlugs,
        preview,
      });
    }

    if (!dry) await this.repository.markSeen(seen, run.id, now);

    // Rows that are no longer in the extract, or no longer qualify: flagged, never changed.
    const gone: string[] = [];
    const noLonger: string[] = [];
    for (const row of rows) {
      const key = osmKey(row.osmType, row.osmId);
      if (qualifying.has(key) || row.state !== 'LINKED' || row.change !== 'NONE') continue;
      (present.has(key) ? noLonger : gone).push(row.id);
    }
    counts.flagged += gone.length + noLonger.length;
    if (!dry) {
      await this.repository.setChange(gone, 'GONE');
      await this.repository.setChange(noLonger, 'NO_LONGER_QUALIFIES');
    }
    return { counts, ...(dry ? { candidates: preview.slice(0, OSM_DRY_RUN_CANDIDATES) } : {}) };
  }

  /** A known OSM key: the same version is only seen; a newer one is applied, flagged or taken. */
  private async reconcileKnown(
    row: VenueWithSpot,
    candidate: OsmCandidate,
    run: CruisingOsmImportRun,
    now: Date,
    dry: boolean,
  ): Promise<'seen' | 'updated' | 'flagged' | 'refreshed'> {
    const bookkeeping = { lastSeenRunId: run.id, lastSeenAt: now };
    const fresh = {
      osmVersion: candidate.version,
      osmEditedAt: candidate.editedAt,
      lat: candidate.lat,
      lng: candidate.lng,
      tags: candidate.tags,
      needsCity: candidate.city === null,
    };
    // Back on the map: the flag that said it was gone lifts itself.
    const reappeared = row.change === 'GONE' || row.change === 'NO_LONGER_QUALIFIES';
    if (row.state !== 'LINKED') {
      // A SKIPPED row and a DUPLICATE row only refresh their OSM data; the decision stays.
      if (!dry && candidate.version > row.osmVersion) {
        await this.repository.updateVenue(row.id, { ...bookkeeping, ...fresh });
        return 'refreshed';
      }
      return 'seen';
    }
    let result: 'seen' | 'updated' | 'flagged' | 'refreshed' = 'seen';
    if (dry) {
      const decision = decideUpdate(
        updateVenueOf(row),
        row.spot ? { status: row.spot.status, fields: spotFields(row.spot, row) } : null,
        candidate,
      );
      return decision.action === 'update'
        ? decision.flagged.length > 0
          ? 'flagged'
          : 'updated'
        : 'seen';
    }
    await this.repository.withVenue(row.id, async (tx) => {
      const venue = tx.venue;
      // The spot row is locked first (after the venue row) and the decision is made from the row
      // the lock returns, never from one read before it: a team edit that committed while the job
      // waited is seen, so it is flagged and not written over.
      const spot = venue.spotId ? await tx.lockSpot(venue.spotId) : null;
      const accepted = { ...fresh, tags: withAcceptedWebsite(venue.tags, candidate.tags) };
      const decision = decideUpdate(
        updateVenueOf(venue),
        spot ? { status: spot.status, fields: spotFields(spot, venue) } : null,
        candidate,
      );
      const lift = reappeared || venue.change === 'GONE' || venue.change === 'NO_LONGER_QUALIFIES';
      if (decision.action === 'seen') {
        await tx.updateVenue({ ...bookkeeping, ...(lift ? { change: 'NONE' } : {}) });
        return;
      }
      if (decision.action === 'refresh') {
        const cleared =
          venue.change === 'CHANGED'
            ? {
                change: 'NONE' as const,
                incomingTags: Prisma.DbNull,
                incomingVersion: null,
                incomingLat: null,
                incomingLng: null,
              }
            : {};
        await tx.updateVenue({
          ...bookkeeping,
          ...accepted,
          ...(lift ? { change: 'NONE' } : {}),
          ...(spot && !['REJECTED', 'HIDDEN', 'REMOVED'].includes(spot.status) ? cleared : {}),
        });
        result = 'refreshed';
        return;
      }
      const spotData: Prisma.CruisingSpotUncheckedUpdateInput = {};
      if (decision.applied.position) {
        spotData.lat = decision.applied.position.lat;
        spotData.lng = decision.applied.position.lng;
        spotData.timeZone = spotTimeZone(
          decision.applied.position.lat,
          decision.applied.position.lng,
        );
      }
      if (decision.applied.accessible !== undefined) spotData.tags = decision.next.tags;
      const appliedSomething = Object.keys(spotData).length > 0;
      const hash = decision.unedited
        ? appliedHash(decision.next, venue.osmFields as OsmField[], venue.origin === 'MERGED')
        : venue.appliedHash;
      const venueData: Prisma.CruisingOsmVenueUncheckedUpdateInput =
        decision.flagged.length === 0
          ? {
              ...bookkeeping,
              ...accepted,
              appliedHash: hash,
              change: 'NONE',
              incomingTags: Prisma.DbNull,
              incomingVersion: null,
              incomingLat: null,
              incomingLng: null,
            }
          : {
              ...bookkeeping,
              appliedHash: hash,
              change: 'CHANGED',
              incomingTags: candidate.tags,
              incomingVersion: candidate.version,
              // The new point is kept with the tags, so applying the position takes it, not the old one.
              incomingLat: candidate.lat,
              incomingLng: candidate.lng,
              ...(decision.applied.position ? { lat: candidate.lat, lng: candidate.lng } : {}),
            };
      if (venue.spotId && appliedSomething) {
        await tx.updateVenue(venueData);
        await tx.updateSpot(venue.spotId, spotData);
      } else {
        await tx.updateVenue(venueData);
      }
      if (appliedSomething && venue.spotId) {
        await this.activity.record(OSM_ACTOR, {
          action: 'cruising.osm_change_applied',
          targetId: venue.spotId,
          targetLabel: String(candidate.tags['name'] ?? ''),
          details: {
            osmType: venue.osmType,
            osmId: String(venue.osmId),
            fields: Object.keys(decision.applied),
            runId: run.id,
          },
        });
      }
      result = decision.flagged.length > 0 ? 'flagged' : appliedSomething ? 'updated' : 'refreshed';
    });
    return result;
  }

  /** A new OSM key: matched against the spots, then a DUPLICATE row or a new PENDING spot. */
  private async reconcileNew(
    candidate: OsmCandidate,
    run: CruisingOsmImportRun,
    now: Date,
    dry: boolean,
    ctx: {
      counts: RunCounts;
      schools: OsmBox[];
      createdSpots: Set<string>;
      takenSlugs: Set<string>;
      preview: Record<string, unknown>[];
    },
  ): Promise<void> {
    const point = { lat: candidate.lat, lng: candidate.lng };
    const spots = (await this.repository.spotsInBox(boxAround(point, OSM_MATCH_METERS))).filter(
      (spot) => !ctx.createdSpots.has(spot.id),
    );
    const matches = matchingSpots(
      { lat: candidate.lat, lng: candidate.lng, name: candidate.name, kind: candidate.kind },
      spots,
    );
    // A spot removed by moderation is never created again.
    if (matches.some((match) => match.spot.status === 'REMOVED')) {
      ctx.counts.skippedRemoved += 1;
      return;
    }
    const nearSchool = isNearSchool(point, ctx.schools);
    const needsCity = candidate.city === null;
    const base = {
      osmType: candidate.type,
      osmId: candidate.id,
      osmVersion: candidate.version,
      osmEditedAt: candidate.editedAt,
      countryCode: run.countryCode,
      lat: candidate.lat,
      lng: candidate.lng,
      tags: candidate.tags,
      needsCity,
      nearSchool,
      firstRunId: run.id,
      lastSeenRunId: run.id,
      lastSeenAt: now,
    };
    const first = matches[0];
    if (first) {
      ctx.counts.duplicates += 1;
      if (ctx.preview.length < OSM_DRY_RUN_CANDIDATES) {
        ctx.preview.push(previewOf(candidate, 'duplicate', first.meters));
      }
      if (dry) return;
      await this.repository.createVenue({
        ...base,
        state: 'DUPLICATE',
        origin: 'CREATED',
        osmFields: [],
        duplicateOfSpotId: first.spot.id,
      });
      return;
    }
    ctx.counts.created += 1;
    if (ctx.preview.length < OSM_DRY_RUN_CANDIDATES) {
      ctx.preview.push(previewOf(candidate, 'create', null));
    }
    if (dry) return;
    const fields = candidateFields(candidate);
    for (let attempt = 1; ; attempt += 1) {
      const slug = await uniqueSlug(
        spotSlugBase(candidate.name),
        async (value) => ctx.takenSlugs.has(value) || (await this.repository.slugTaken(value)),
      );
      try {
        const spotId = await this.repository.createSpotWithVenue(
          {
            slug,
            name: candidate.name,
            type: candidate.kind,
            lat: candidate.lat,
            lng: candidate.lng,
            countryCode: run.countryCode,
            city: candidate.city ?? '',
            citySlug: citySlugFor(candidate.city),
            description: '',
            tags: candidateSpotTags(candidate),
            openingHours: candidate.openingHours,
            timeZone: spotTimeZone(candidate.lat, candidate.lng),
            status: 'PENDING',
            createdById: null,
          },
          {
            ...base,
            state: 'LINKED',
            origin: 'CREATED',
            osmFields: [...CREATED_FIELDS],
            anchorLat: candidate.lat,
            anchorLng: candidate.lng,
            appliedHash: appliedHash(fields, CREATED_FIELDS, false),
          },
        );
        ctx.createdSpots.add(spotId);
        ctx.takenSlugs.add(slug);
        return;
      } catch (error) {
        if (!isUniqueViolation(error) || attempt >= 3) throw error;
      }
    }
  }
}

function citySlugFor(city: string | null): string {
  return city ? citySlugOf(city) : 'other';
}

function previewOf(
  candidate: OsmCandidate,
  outcome: 'create' | 'duplicate',
  meters: number | null,
) {
  return {
    name: candidate.name,
    kind: candidate.kind,
    city: candidate.city,
    outcome,
    distanceToDuplicate: meters === null ? null : Math.round(meters),
  };
}

function hasVenueKey(element: OsmElement): boolean {
  return Object.keys(element.tags).some((key) => /(?:^|:)(?:lgbtq|gay)$/.test(key));
}

function collect(
  element: OsmElement,
  towns: OsmTown[],
  schools: OsmBox[],
  retained: Map<string, OsmElement>,
): void {
  const tags = element.tags;
  const place = tags['place'];
  if (element.type === 'NODE' && (place === 'city' || place === 'town' || place === 'village')) {
    const name = tags['name']?.trim();
    if (name) towns.push({ name: name.slice(0, 80), lat: element.lat, lng: element.lng });
  }
  const amenity = tags['amenity'];
  if (
    amenity === 'school' ||
    amenity === 'kindergarten' ||
    amenity === 'childcare' ||
    tags['leisure'] === 'playground'
  ) {
    schools.push(element.box);
  }
  if (hasVenueKey(element)) retained.set(osmKey(element.type, element.id), element);
}

function dateOf(value: string | null): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function latest(dates: (Date | null)[]): Date | null {
  let best: Date | null = null;
  for (const date of dates) if (date && (!best || date > best)) best = date;
  return best;
}
