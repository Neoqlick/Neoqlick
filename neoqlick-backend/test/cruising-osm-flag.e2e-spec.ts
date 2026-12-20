import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootOsm, COUNTRY, send, type OsmHarness, type Person } from './osm-harness.js';

/** A box around the specs' spots that no other spec's spot is in (Uruguay's coast, far east). */
const AT = { lat: -34.45, lng: -53.9 };
const BOX = `${AT.lng - 0.01},${AT.lat - 0.01},${AT.lng + 0.01},${AT.lat + 0.01}`;

describe('Cruising: the OpenStreetMap flag on the list, city and map answers (e2e)', () => {
  let h: OsmHarness;
  let api: ReturnType<typeof send>;
  let member: Person;
  let city: string;
  let citySlug: string;
  const names: Record<'imported' | 'importedByMember' | 'own' | 'orphan', string> = {
    imported: '',
    importedByMember: '',
    own: '',
    orphan: '',
  };

  async function spot(name: string, n: number, createdById: string | null, venueOsmId?: number) {
    const made = await h.prisma.cruisingSpot.create({
      data: {
        slug: `${h.tag}-${name.split(' ')[0]!.toLowerCase()}`,
        name,
        type: 'BAR_CLUB',
        lat: AT.lat + n / 1000,
        lng: AT.lng,
        countryCode: COUNTRY,
        city,
        citySlug,
        description: 'A place for the flag spec.',
        status: 'LIVE',
        createdById,
      },
    });
    if (venueOsmId !== undefined) {
      await h.prisma.cruisingOsmVenue.create({
        data: {
          osmType: 'NODE',
          osmId: BigInt(venueOsmId),
          osmVersion: 1,
          osmEditedAt: new Date(),
          countryCode: COUNTRY,
          lat: made.lat,
          lng: made.lng,
          tags: {},
          state: 'LINKED',
          spotId: made.id,
          firstRunId: randomUUID(),
          lastSeenRunId: randomUUID(),
          lastSeenAt: new Date(),
        },
      });
    }
    return made;
  }

  beforeAll(async () => {
    h = await bootOsm();
    api = send(h.app);
    member = await h.member();
    city = `Flagville ${h.tag}`;
    citySlug = `flagville-${h.tag}`;
    const base = Math.floor(Math.random() * 1_000_000) + 9_000_000_000;
    names.imported = `Imported ${h.tag}`;
    names.importedByMember = `Adopted ${h.tag}`;
    names.own = `Owned ${h.tag}`;
    names.orphan = `Orphan ${h.tag}`;
    // The import made it: no creator.
    await spot(names.imported, 1, null, base);
    // The same, but a member is its creator (the flag follows the venue row, not the creator).
    await spot(names.importedByMember, 2, member.id, base + 1);
    // A member's own spot: no venue row.
    await spot(names.own, 3, member.id);
    // No creator and no venue row (a spot whose proposer deleted the account): not imported either.
    await spot(names.orphan, 4, null);
  });

  afterAll(async () => {
    await h?.close();
  });

  const expected = (list: { name: string; osm: boolean }[]) =>
    Object.fromEntries(list.filter((s) => s.name.endsWith(h.tag)).map((s) => [s.name, s.osm]));

  const want = () => ({
    [names.imported]: true,
    [names.importedByMember]: true,
    [names.own]: false,
    [names.orphan]: false,
  });

  it('flags a spot of the search that has a venue row, whoever made it', async () => {
    const res = await api.get(`/cruising/search?q=${h.tag}`);
    expect(res.status).toBe(200);
    expect(expected(res.body.spots)).toEqual(want());
  });

  it('flags a spot of the city answer that has a venue row, whoever made it', async () => {
    const res = await api.get(`/cruising/places/${COUNTRY.toLowerCase()}/${citySlug}`);
    expect(res.status).toBe(200);
    expect(expected(res.body.items)).toEqual(want());
  });

  it('flags a spot of the map answer that has a venue row, whoever made it', async () => {
    const res = await api.get(`/cruising/spots?bbox=${BOX}`);
    expect(res.status).toBe(200);
    expect(expected(res.body.items)).toEqual(want());
  });

  it('follows the venue row: unlinking it clears the flag, linking one sets it', async () => {
    const own = await h.prisma.cruisingSpot.findFirstOrThrow({ where: { name: names.own } });
    const adopted = await h.prisma.cruisingSpot.findFirstOrThrow({
      where: { name: names.importedByMember },
    });
    const venue = await h.prisma.cruisingOsmVenue.findFirstOrThrow({
      where: { spotId: adopted.id },
    });
    await h.prisma.cruisingOsmVenue.update({ where: { id: venue.id }, data: { spotId: own.id } });
    const res = await api.get(`/cruising/places/${COUNTRY.toLowerCase()}/${citySlug}`);
    expect(expected(res.body.items)).toEqual({
      ...want(),
      [names.own]: true,
      [names.importedByMember]: false,
    });
    const map = await api.get(`/cruising/spots?bbox=${BOX}`);
    expect(expected(map.body.items)).toEqual({
      ...want(),
      [names.own]: true,
      [names.importedByMember]: false,
    });
  });
});
