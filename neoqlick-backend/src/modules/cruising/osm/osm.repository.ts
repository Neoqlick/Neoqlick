import { Injectable } from '@nestjs/common';
import { Prisma, type CruisingOsmChange } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import type { Bbox } from '../cruising.rules.js';

export type VenueWithSpot = Prisma.CruisingOsmVenueGetPayload<{ include: { spot: true } }>;

/** The filters of the queue. */
export interface VenueFilter {
  country?: string;
  /** PENDING: a spot still PENDING; the others are the row's `state`. */
  state?: 'PENDING' | 'LINKED' | 'DUPLICATE' | 'SKIPPED';
  /** FLAGGED: any change other than NONE. */
  change?: CruisingOsmChange | 'FLAGGED';
  kind?: 'SAUNA' | 'BAR_CLUB' | 'CINEMA';
  needsCity?: boolean;
}

const KIND_SQL: Record<'SAUNA' | 'BAR_CLUB' | 'CINEMA', Prisma.Sql> = {
  SAUNA: Prisma.sql`v.tags->>'leisure' = 'sauna'`,
  BAR_CLUB: Prisma.sql`v.tags->>'amenity' IN ('bar', 'pub', 'nightclub') AND coalesce(v.tags->>'leisure', '') <> 'sauna'`,
  CINEMA: Prisma.sql`v.tags->>'amenity' = 'cinema' AND coalesce(v.tags->>'leisure', '') <> 'sauna'`,
};

/** Every database access of the OpenStreetMap import. */
@Injectable()
export class OsmRepository {
  constructor(private readonly prisma: PrismaService) {}

  // ---- Runs --------------------------------------------------------------------------------------

  createRun(data: Prisma.CruisingOsmImportRunUncheckedCreateInput) {
    return this.prisma.cruisingOsmImportRun.create({ data });
  }

  findRun(id: string) {
    return this.prisma.cruisingOsmImportRun.findUnique({ where: { id } });
  }

  async listRuns(skip: number, take: number) {
    const [items, total] = await Promise.all([
      this.prisma.cruisingOsmImportRun.findMany({
        orderBy: [{ queuedAt: 'desc' }, { id: 'desc' }],
        skip,
        take,
      }),
      this.prisma.cruisingOsmImportRun.count(),
    ]);
    return { items, total };
  }

  /** One run is queued or running (the API's single lane). */
  async busy(): Promise<boolean> {
    return (
      (await this.prisma.cruisingOsmImportRun.count({
        where: { status: { in: ['QUEUED', 'RUNNING'] } },
      })) > 0
    );
  }

  /** When the country's last real run that ended DONE or UNCHANGED finished. */
  async lastFinishedAt(countryCode: string): Promise<Date | null> {
    const run = await this.prisma.cruisingOsmImportRun.findFirst({
      where: { countryCode, dryRun: false, status: { in: ['DONE', 'UNCHANGED'] } },
      orderBy: { finishedAt: 'desc' },
      select: { finishedAt: true },
    });
    return run?.finishedAt ?? null;
  }

  /** The last real run that ended DONE: the baseline of the conditional request and the counts. */
  lastDoneRun(countryCode: string) {
    return this.prisma.cruisingOsmImportRun.findFirst({
      where: { countryCode, dryRun: false, status: 'DONE' },
      orderBy: { finishedAt: 'desc' },
    });
  }

  /** Takes the oldest QUEUED run and marks it RUNNING; null when there is none (or it was taken). */
  async claimNextRun(now: Date) {
    const next = await this.prisma.cruisingOsmImportRun.findFirst({
      where: { status: 'QUEUED' },
      orderBy: [{ queuedAt: 'asc' }, { id: 'asc' }],
    });
    if (!next) return null;
    const taken = await this.prisma.cruisingOsmImportRun.updateMany({
      where: { id: next.id, status: 'QUEUED' },
      data: { status: 'RUNNING', startedAt: now },
    });
    return taken.count === 1 ? { ...next, status: 'RUNNING' as const, startedAt: now } : null;
  }

  finishRun(id: string, data: Prisma.CruisingOsmImportRunUncheckedUpdateInput) {
    return this.prisma.cruisingOsmImportRun.update({ where: { id }, data });
  }

  /** RUNNING rows started before `before` (null: all of them) become FAILED. */
  async failRunning(error: string, now: Date, before: Date | null): Promise<number> {
    const result = await this.prisma.cruisingOsmImportRun.updateMany({
      where: { status: 'RUNNING', ...(before ? { startedAt: { lt: before } } : {}) },
      data: { status: 'FAILED', error, finishedAt: now },
    });
    return result.count;
  }

  // ---- The job's reads and writes ----------------------------------------------------------------

  /** Every venue row of a country, with its spot. */
  venuesOfCountry(countryCode: string) {
    return this.prisma.cruisingOsmVenue.findMany({
      where: { countryCode },
      include: { spot: true },
    });
  }

  /** The spots of every status in a box, for matching. */
  async spotsInBox(box: Bbox) {
    const rows = await this.prisma.cruisingSpot.findMany({
      where: {
        lat: { gte: box.minLat, lte: box.maxLat },
        lng: { gte: box.minLng, lte: box.maxLng },
      },
      select: { id: true, slug: true, name: true, type: true, lat: true, lng: true, status: true },
    });
    return rows.map((row) => ({ ...row, lat: Number(row.lat), lng: Number(row.lng) }));
  }

  async slugTaken(slug: string): Promise<boolean> {
    return (await this.prisma.cruisingSpot.count({ where: { slug } })) > 0;
  }

  /** A spot and its venue row in one transaction. */
  createSpotWithVenue(
    spot: Prisma.CruisingSpotUncheckedCreateInput,
    venue: Omit<Prisma.CruisingOsmVenueUncheckedCreateInput, 'spotId'>,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.cruisingSpot.create({ data: spot, select: { id: true } });
      await tx.cruisingOsmVenue.create({ data: { ...venue, spotId: created.id } });
      return created.id;
    });
  }

  createVenue(data: Prisma.CruisingOsmVenueUncheckedCreateInput) {
    return this.prisma.cruisingOsmVenue.create({ data });
  }

  updateVenue(id: string, data: Prisma.CruisingOsmVenueUncheckedUpdateInput) {
    return this.prisma.cruisingOsmVenue.update({ where: { id }, data });
  }

  /** A row's data and its spot's changes together. */
  updateVenueAndSpot(
    venueId: string,
    venue: Prisma.CruisingOsmVenueUncheckedUpdateInput,
    spotId: string,
    spot: Prisma.CruisingSpotUncheckedUpdateInput,
  ) {
    return this.prisma.$transaction([
      this.prisma.cruisingOsmVenue.update({ where: { id: venueId }, data: venue }),
      this.prisma.cruisingSpot.update({
        where: { id: spotId },
        data: { ...spot, contentUpdatedAt: new Date() },
      }),
    ]);
  }

  /** The rows seen again in a run, with no other change. */
  async markSeen(ids: string[], runId: string, now: Date): Promise<void> {
    for (let i = 0; i < ids.length; i += 1000) {
      await this.prisma.cruisingOsmVenue.updateMany({
        where: { id: { in: ids.slice(i, i + 1000) } },
        data: { lastSeenRunId: runId, lastSeenAt: now },
      });
    }
  }

  async setChange(ids: string[], change: CruisingOsmChange): Promise<void> {
    for (let i = 0; i < ids.length; i += 1000) {
      await this.prisma.cruisingOsmVenue.updateMany({
        where: { id: { in: ids.slice(i, i + 1000) } },
        data: { change },
      });
    }
  }

  // ---- The queue ----------------------------------------------------------------------------------

  private where(filter: VenueFilter): Prisma.Sql {
    const parts: Prisma.Sql[] = [Prisma.sql`TRUE`];
    if (filter.country) parts.push(Prisma.sql`v.country_code = ${filter.country}`);
    if (filter.state === 'PENDING') {
      parts.push(Prisma.sql`v.state = 'LINKED' AND s.status = 'PENDING'`);
    } else if (filter.state) {
      parts.push(Prisma.sql`v.state = ${filter.state}::"CruisingOsmState"`);
    }
    if (filter.change === 'FLAGGED') parts.push(Prisma.sql`v.change <> 'NONE'`);
    else if (filter.change)
      parts.push(Prisma.sql`v.change = ${filter.change}::"CruisingOsmChange"`);
    if (filter.kind) parts.push(KIND_SQL[filter.kind]);
    if (filter.needsCity !== undefined) parts.push(Prisma.sql`v.needs_city = ${filter.needsCity}`);
    return Prisma.join(parts, ' AND ');
  }

  /** A page of the queue, by country, city and name. */
  async listVenues(filter: VenueFilter, skip: number, take: number) {
    const where = this.where(filter);
    const ids = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT v.id FROM cruising_osm_venues v
      LEFT JOIN cruising_spots s ON s.id = v.spot_id
      WHERE ${where}
      ORDER BY v.country_code ASC,
        lower(coalesce(s.city, v.tags->>'_city', '')) ASC,
        lower(coalesce(s.name, v.tags->>'name', '')) ASC, v.id ASC
      LIMIT ${take} OFFSET ${skip}`;
    const counted = await this.prisma.$queryRaw<{ total: number }[]>`
      SELECT count(*)::int AS total FROM cruising_osm_venues v
      LEFT JOIN cruising_spots s ON s.id = v.spot_id
      WHERE ${where}`;
    const rows = await this.prisma.cruisingOsmVenue.findMany({
      where: { id: { in: ids.map((row) => row.id) } },
      include: {
        spot: true,
        duplicateOf: {
          select: {
            id: true,
            slug: true,
            name: true,
            type: true,
            lat: true,
            lng: true,
            status: true,
          },
        },
      },
    });
    const order = new Map(ids.map((row, index) => [row.id, index]));
    rows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    return { rows, total: counted[0]?.total ?? 0 };
  }

  findVenue(id: string) {
    return this.prisma.cruisingOsmVenue.findUnique({
      where: { id },
      include: {
        spot: true,
        duplicateOf: {
          select: {
            id: true,
            slug: true,
            name: true,
            type: true,
            lat: true,
            lng: true,
            status: true,
          },
        },
      },
    });
  }

  /** How many other imported rows are within about 75 m of each of these (the "near" note). */
  async nearCounts(ids: string[]): Promise<Map<string, number>> {
    if (ids.length === 0) return new Map();
    const rows = await this.prisma.$queryRaw<{ id: string; near: number }[]>`
      SELECT a.id, count(b.id)::int AS near
      FROM cruising_osm_venues a
      JOIN cruising_osm_venues b
        ON b.id <> a.id
       AND b.lat BETWEEN a.lat - 0.0008 AND a.lat + 0.0008
       AND b.lng BETWEEN a.lng - 0.0008 / greatest(cos(radians(a.lat::float8)), 0.01)
                     AND a.lng + 0.0008 / greatest(cos(radians(a.lat::float8)), 0.01)
       AND sqrt(power((b.lat - a.lat)::float8 * 111320, 2)
              + power((b.lng - a.lng)::float8 * 111320 * cos(radians(a.lat::float8)), 2)) <= 75
      WHERE a.id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
      GROUP BY a.id`;
    return new Map(rows.map((row) => [row.id, row.near]));
  }

  /** The row of a spot, if it came from OSM. */
  venueOfSpot(spotId: string) {
    return this.prisma.cruisingOsmVenue.findUnique({ where: { spotId } });
  }

  venuesOfSpots(spotIds: string[]) {
    return this.prisma.cruisingOsmVenue.findMany({ where: { spotId: { in: spotIds } } });
  }

  /** What the public file is built from: the venues of LIVE spots. */
  liveVenues() {
    return this.prisma.cruisingOsmVenue.findMany({
      where: { state: 'LINKED', spot: { status: 'LIVE' } },
      select: {
        osmType: true,
        osmId: true,
        osmVersion: true,
        lat: true,
        lng: true,
        origin: true,
        osmFields: true,
        tags: true,
        websiteHidden: true,
        spot: {
          select: {
            name: true,
            type: true,
            city: true,
            lat: true,
            lng: true,
            openingHours: true,
            tags: true,
          },
        },
      },
      orderBy: [{ osmType: 'asc' }, { osmId: 'asc' }],
    });
  }

  // ---- Decisions and updates under a lock ------------------------------------------------------

  /**
   * Runs `work` with the venue row locked (`FOR UPDATE`) and read again inside the lock, so a
   * decision and a run never both act on a stale row. Lock order, everywhere: the venue row first,
   * then a spot row (`VenueTx.lockSpot`), never the other way round. Null: no such row.
   */
  async withVenue<T>(id: string, work: (tx: VenueTx) => Promise<T>): Promise<T | null> {
    return this.prisma.$transaction(
      async (client) => {
        const locked = await client.$queryRaw<{ id: string }[]>`
          SELECT id FROM cruising_osm_venues WHERE id = ${id}::uuid FOR UPDATE`;
        if (locked.length === 0) return null;
        const venue = await client.cruisingOsmVenue.findUniqueOrThrow({
          where: { id },
          include: { spot: true },
        });
        return work(new VenueTx(client, venue));
      },
      { timeout: 15_000 },
    );
  }
}

/** What a decision can do while it holds the venue row. */
export class VenueTx {
  constructor(
    private readonly client: Prisma.TransactionClient,
    readonly venue: VenueWithSpot,
  ) {}

  /** Locks a spot row and reads it (after the venue row, always). */
  async lockSpot(spotId: string) {
    const locked = await this.client.$queryRaw<{ id: string }[]>`
      SELECT id FROM cruising_spots WHERE id = ${spotId}::uuid FOR UPDATE`;
    if (locked.length === 0) return null;
    return this.client.cruisingSpot.findUniqueOrThrow({ where: { id: spotId } });
  }

  /** The spot that took this venue (merge): its row, unless another venue holds it already. */
  linkedVenueOf(spotId: string) {
    return this.client.cruisingOsmVenue.findUnique({ where: { spotId } });
  }

  updateVenue(data: Prisma.CruisingOsmVenueUncheckedUpdateInput) {
    return this.client.cruisingOsmVenue.update({ where: { id: this.venue.id }, data });
  }

  updateSpot(spotId: string, data: Prisma.CruisingSpotUncheckedUpdateInput) {
    return this.client.cruisingSpot.update({
      where: { id: spotId },
      data: { ...data, contentUpdatedAt: new Date() },
    });
  }

  async slugTaken(slug: string): Promise<boolean> {
    return (await this.client.cruisingSpot.count({ where: { slug } })) > 0;
  }

  createSpot(data: Prisma.CruisingSpotUncheckedCreateInput) {
    return this.client.cruisingSpot.create({ data, select: { id: true } });
  }
}
