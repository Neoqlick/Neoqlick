import { describe, expect, it } from 'vitest';
import { distanceMeters } from '../cruising.rules.js';
import { OSM_COUNTRY_FILES, OSM_MAX_EXTRACT_BYTES, OSM_RUN_TIMEOUT_MS } from './osm.constants.js';
import {
  appliedHash,
  boxCentre,
  candidateFields,
  candidateFromStored,
  checkOpeningHours,
  checkWebsite,
  classify,
  cleanVenueName,
  compatibleTypes,
  decideUpdate,
  diceCoefficient,
  distanceToBox,
  isNearSchool,
  isPrivatePlace,
  isShrunk,
  matchingSpots,
  nearestTown,
  nextHop,
  osmUrl,
  qualifiesAsGayVenue,
  requiredDownloadBytes,
  runTooSoon,
  similarNames,
  venueKind,
  withAcceptedWebsite,
  type OsmElement,
  type OsmField,
  type UpdateSpot,
  type UpdateVenue,
} from './osm.rules.js';

const POINT = { lat: 40.4, lng: -3.7 };

/** A point `meters` north of `from` (one degree of latitude is 111194.9 m on the sphere used). */
function north(from: { lat: number; lng: number }, meters: number) {
  return { lat: from.lat + meters / 111194.93, lng: from.lng };
}

function element(tags: Record<string, string>, over: Partial<OsmElement> = {}): OsmElement {
  return {
    type: 'NODE',
    id: 1n,
    version: 1,
    editedAt: new Date('2026-01-01T00:00:00Z'),
    lat: POINT.lat,
    lng: POINT.lng,
    box: { minLat: POINT.lat, maxLat: POINT.lat, minLng: POINT.lng, maxLng: POINT.lng },
    tags,
    ...over,
  };
}

const BAR = { amenity: 'bar', lgbtq: 'primary', name: 'Bar Uno' };

function candidate(tags: Record<string, string> = BAR, over: Partial<OsmElement> = {}) {
  const result = classify(element(tags, over), []);
  if (!result.ok) throw new Error(`not a venue: ${result.reason}`);
  return result.candidate;
}

function skipped(tags: Record<string, string>) {
  const result = classify(element(tags), []);
  return result.ok ? 'imported' : result.reason;
}

describe('which tags count as a gay venue', () => {
  it.each([
    [{ lgbtq: 'primary' }, true],
    [{ lgbtq: 'only' }, true],
    [{ gay: 'yes' }, true],
    [{ gay: 'only' }, true],
    [{ gay: 'primary' }, true],
    [{ lgbtq: 'welcome' }, false],
    [{ lgbtq: 'yes' }, false],
    [{ lgbtq: 'friendly' }, false],
    [{ lgbtq: 'no' }, false],
    [{ gay: 'no' }, false],
    [{ 'disused:lgbtq': 'primary' }, false],
    [{}, false],
  ])('%j gives %s', (tags, expected) => {
    expect(qualifiesAsGayVenue(tags)).toBe(expected);
  });
});

describe('the kind of venue', () => {
  it.each<[Record<string, string>, string, string[]]>([
    [{ leisure: 'sauna' }, 'SAUNA', ['INDOOR']],
    [{ amenity: 'bar' }, 'BAR_CLUB', ['INDOOR']],
    [{ amenity: 'pub' }, 'BAR_CLUB', ['INDOOR']],
    [{ amenity: 'nightclub' }, 'BAR_CLUB', ['INDOOR', 'NIGHT']],
    [{ amenity: 'cinema' }, 'CINEMA', ['INDOOR']],
    [{ leisure: 'sauna', amenity: 'bar' }, 'SAUNA', ['INDOOR']],
  ])('%j is %s', (tags, type, spotTags) => {
    expect(venueKind(tags)).toEqual({ type, spotTags });
  });

  it.each<Record<string, string>>([
    { amenity: 'restaurant' },
    { shop: 'clothes' },
    { tourism: 'hotel' },
    { natural: 'beach' },
    { leisure: 'park' },
    { highway: 'path' },
    { 'disused:amenity': 'bar' },
  ])('%j is not one', (tags) => {
    expect(venueKind(tags)).toBeNull();
  });
});

describe('classifying an element', () => {
  it('imports each qualifying tag on each kind', () => {
    const qualifiers: Record<string, string>[] = [
      { lgbtq: 'primary' },
      { lgbtq: 'only' },
      { gay: 'yes' },
    ];
    for (const qualifier of qualifiers) {
      for (const [kind, type] of [
        [{ leisure: 'sauna' }, 'SAUNA'],
        [{ amenity: 'bar' }, 'BAR_CLUB'],
        [{ amenity: 'nightclub' }, 'BAR_CLUB'],
        [{ amenity: 'cinema' }, 'CINEMA'],
      ] as const) {
        expect(candidate({ ...qualifier, ...kind, name: 'Venue' }).kind).toBe(type);
      }
    }
  });

  it('counts a qualifying tag on a restaurant, a beach, a park or a highway as the wrong kind', () => {
    const wrong: Record<string, string>[] = [
      { amenity: 'restaurant' },
      { natural: 'beach' },
      { leisure: 'park' },
      { highway: 'path' },
      { leisure: 'nature_reserve' },
    ];
    for (const kind of wrong) {
      expect(skipped({ lgbtq: 'primary', name: 'X Place', ...kind })).toBe('skippedKind');
    }
  });

  it('ignores an element with no qualifying tag, silently', () => {
    expect(skipped({ ...BAR, lgbtq: 'welcome' })).toBe('notVenue');
  });

  it('drops every residential building, whatever the name', () => {
    for (const building of [
      'house',
      'detached',
      'semidetached_house',
      'terrace',
      'apartments',
      'residential',
      'bungalow',
      'dormitory',
    ]) {
      expect(skipped({ ...BAR, building })).toBe('skippedPrivate');
      expect(isPrivatePlace({ building })).toBe(true);
    }
    expect(isPrivatePlace({ building: 'commercial' })).toBe(false);
    expect(isPrivatePlace({ building: 'yes' })).toBe(false);
  });

  it('drops private and closed access, and an element with no name', () => {
    expect(skipped({ ...BAR, access: 'private' })).toBe('skippedPrivate');
    expect(skipped({ ...BAR, access: 'no' })).toBe('skippedPrivate');
    expect(skipped({ ...BAR, access: 'customers' })).toBe('imported');
    expect(skipped({ amenity: 'bar', lgbtq: 'primary' })).toBe('skippedPrivate');
    expect(skipped({ ...BAR, name: '   ' })).toBe('skippedPrivate');
  });

  it('does not count a qualifying tag that only appears behind a lifecycle prefix', () => {
    for (const prefix of ['disused', 'abandoned', 'was', 'demolished']) {
      expect(skipped({ [`${prefix}:amenity`]: 'bar', lgbtq: 'primary', name: 'Old Bar' })).toBe(
        'skippedKind',
      );
      expect(skipped({ amenity: 'bar', [`${prefix}:lgbtq`]: 'primary', name: 'Old Bar' })).toBe(
        'notVenue',
      );
    }
  });

  it('drops a name that shares a contact', () => {
    for (const name of [
      'Bar +34 612 345 678',
      'Bar @barmadrid',
      'Bar whatsapp',
      'bar@example.com',
    ]) {
      expect(skipped({ ...BAR, name })).toBe('skippedName');
    }
  });

  it('keeps none of the tags outside the allow-list', () => {
    const made = candidate({
      ...BAR,
      phone: '+34 600 000 000',
      'contact:phone': '+34 600 000 001',
      email: 'a@b.es',
      'contact:email': 'a@b.es',
      description: 'A long text',
      note: 'a note',
      operator: 'Someone',
      'addr:street': 'Calle Mayor',
      'addr:housenumber': '4',
      'addr:postcode': '28001',
      'contact:facebook': 'https://facebook.com/x',
      wheelchair: 'yes',
    });
    expect(Object.keys(made.tags).toSorted()).toEqual(['amenity', 'lgbtq', 'name', 'wheelchair']);
  });

  it('gives a way or a relation the bounding box centre at 5 decimals', () => {
    const box = { minLat: 40.1, maxLat: 40.200001, minLng: -3.8, maxLng: -3.7 };
    expect(boxCentre(box)).toEqual({ lat: 40.15, lng: -3.75 });
    expect(boxCentre({ minLat: 0, maxLat: 1 / 3, minLng: 0, maxLng: 0 }).lat).toBe(0.16667);
  });

  it('reads wheelchair=yes as ACCESSIBLE and never invents the inside tags', () => {
    const made = candidate({ ...BAR, wheelchair: 'yes' });
    expect(candidateFields(made).tags).toEqual(['INDOOR', 'ACCESSIBLE']);
    expect(candidateFields(candidate()).tags).toEqual(['INDOOR']);
    expect(candidateFields(made).tags).not.toContain('GLORY_HOLES');
    expect(candidateFields(made).tags).not.toContain('DARKROOM');
  });

  it('takes the city from addr:city, else the nearest town within 15 km, else none', () => {
    expect(candidate({ ...BAR, 'addr:city': 'Getafe' }).city).toBe('Getafe');
    const near = classify(element(BAR), [{ name: 'Madrid', ...north(POINT, 14_900) }]);
    expect(near.ok && near.candidate.city).toBe('Madrid');
    const far = classify(element(BAR), [{ name: 'Madrid', ...north(POINT, 15_100) }]);
    expect(far.ok && far.candidate.city).toBeNull();
    expect(nearestTown(POINT, [])).toBeNull();
    expect(
      nearestTown(POINT, [
        { name: 'Far', ...north(POINT, 9000) },
        { name: 'Near', ...north(POINT, 3000) },
      ]),
    ).toBe('Near');
  });

  it('builds the OSM link of an element', () => {
    expect(osmUrl('NODE', 12n)).toBe('https://www.openstreetmap.org/node/12');
    expect(osmUrl('WAY', 12n)).toBe('https://www.openstreetmap.org/way/12');
    expect(osmUrl('RELATION', 12n)).toBe('https://www.openstreetmap.org/relation/12');
  });
});

describe('a venue name', () => {
  it('removes control and bidirectional characters and collapses spaces', () => {
    expect(cleanVenueName('  Bar \u0007 Uno‮  ')).toBe('Bar Uno');
    expect(cleanVenueName('Bar⁦ X⁩')).toBe('Bar X');
  });

  it('cuts at 80 characters, at a word', () => {
    const exactly80 = `${'a'.repeat(79)}b`;
    expect(cleanVenueName(exactly80)).toBe(exactly80);
    const cut = cleanVenueName(`${'word '.repeat(20)}tail`)!;
    expect(cut.length).toBeLessThanOrEqual(80);
    expect(cut.endsWith('word')).toBe(true);
    expect(cleanVenueName('x'.repeat(81))).toBe('x'.repeat(80));
    expect(cleanVenueName(`${'a'.repeat(79)} b`)).toBe('a'.repeat(79));
  });

  it('refuses nothing left or a single character', () => {
    expect(cleanVenueName(undefined)).toBeNull();
    expect(cleanVenueName('\u0007‮')).toBeNull();
    expect(cleanVenueName('A')).toBeNull();
    expect(cleanVenueName('AB')).toBe('AB');
  });
});

describe('opening hours', () => {
  it.each([
    'Mo-Fr 09:00-18:00; PH off',
    'Mo,We 10:00-14:00, 16:00-20:00',
    'Su off',
    'Sa 22:00-06:00',
  ])('keeps %j', (hours) => {
    expect(checkOpeningHours(hours)).toBe(hours);
  });

  it.each([
    'call 555 123 456',
    'Mo-Fr 09:00-18:00 https://example.com',
    'www.example.com',
    '24/7',
    'Mo-Fr 09:00-18:00 (summer)',
    'Mo 0034612345678',
    'Mon-Fri 09:00',
    'sunrise-sunset',
    '',
    '   ',
  ])('leaves %j empty', (hours) => {
    expect(checkOpeningHours(hours)).toBeNull();
  });

  it('allows 200 characters and refuses 201', () => {
    const at200 = `${'Mo '.repeat(66)}Mo`;
    expect(at200).toHaveLength(200);
    expect(checkOpeningHours(at200)).toBe(at200);
    const at201 = `${at200},`;
    expect(at201).toHaveLength(201);
    expect(checkOpeningHours(at201)).toBeNull();
  });

  it('counts the skipped hours of a candidate', () => {
    const bad = candidate({ ...BAR, opening_hours: 'call 555 123 456' });
    expect(bad.openingHours).toBeNull();
    expect(bad.hoursRejected).toBe(true);
    const good = candidate({ ...BAR, opening_hours: 'Mo-Fr 09:00-18:00; PH off' });
    expect(good.openingHours).toBe('Mo-Fr 09:00-18:00; PH off');
    expect(good.hoursRejected).toBe(false);
    expect(candidate().hoursRejected).toBe(false);
  });
});

describe('a venue website', () => {
  it('keeps an http or https address with a host name', () => {
    expect(checkWebsite('https://www.example.com/')).toEqual({
      url: 'https://www.example.com/',
      host: 'www.example.com',
    });
    expect(checkWebsite('http://example.es/menu?x=1')?.host).toBe('example.es');
  });

  it.each([
    'javascript:alert(1)',
    'data:text/html,hi',
    'ftp://example.com/',
    'mailto:a@b.com',
    'www.example.com',
    'example.com',
    'https://user:pass@example.com/',
    'https://user@example.com/',
    'http://192.168.1.1/',
    'http://8.8.8.8/x',
    'http://[::1]/',
    'http://2130706433/',
    'http://localhost/',
    'https://intranet/',
    '',
  ])('refuses %j', (website) => {
    expect(checkWebsite(website)).toBeNull();
  });

  it('allows 300 characters and refuses 301', () => {
    const base = 'https://example.com/';
    expect(checkWebsite(base + 'a'.repeat(300 - base.length))).not.toBeNull();
    expect(checkWebsite(base + 'a'.repeat(301 - base.length))).toBeNull();
  });

  it('shows an internationalised host in punycode and refuses a host mixing scripts', () => {
    expect(checkWebsite('https://bücher.example/')?.host).toBe('xn--bcher-kva.example');
    expect(checkWebsite('https://пример.рф/')?.host).toBe('xn--e1afmkfd.xn--p1ai');
    // A Cyrillic "а" inside a Latin name, and a Greek "ο" inside another.
    expect(checkWebsite('https://аpple.com/')).toBeNull();
    expect(checkWebsite('https://gοogle.com/')).toBeNull();
  });

  it.each([
    'https://facebook.com/barx',
    'https://www.facebook.com/barx',
    'https://m.instagram.com/barx',
    'https://linktr.ee/barx',
    'https://t.me/barx',
    'https://x.com/barx',
    'https://wa.me/34600000000',
  ])('drops the social address %s', (website) => {
    expect(checkWebsite(website)).toBeNull();
  });

  it('does not take a host that only ends like a social one', () => {
    expect(checkWebsite('https://notfacebook.com/')).not.toBeNull();
    expect(checkWebsite('https://barx.com/instagram.com')).not.toBeNull();
  });

  it('falls back to contact:website and stores only the checked one', () => {
    const made = candidate({
      ...BAR,
      website: 'https://facebook.com/barx',
      'contact:website': 'https://barx.es/',
    });
    expect(made.website).toBe('https://barx.es/');
    expect(made.tags['website']).toBe('https://barx.es/');
    expect(made.tags['contact:website']).toBeUndefined();
    const none = candidate({ ...BAR, website: 'javascript:alert(1)' });
    expect(none.website).toBeNull();
    expect(none.tags['website']).toBeUndefined();
  });
});

describe('the school check', () => {
  const school = { minLat: 40.4, maxLat: 40.401, minLng: -3.7, maxLng: -3.698 };

  it('measures to the nearest point of the area, not to its centre', () => {
    const centre = boxCentre(school);
    // 60 m south of the school's southern edge, and farther than 100 m from its centre.
    const venue = north({ lat: school.minLat, lng: centre.lng }, -60);
    expect(distanceMeters(venue, centre)).toBeGreaterThan(100);
    expect(distanceToBox(venue, school)).toBeCloseTo(60, 0);
    expect(isNearSchool(venue, [school])).toBe(true);
  });

  it('is inside the 100 m line and outside it', () => {
    const at = (meters: number) => north({ lat: school.minLat, lng: -3.699 }, -meters);
    expect(isNearSchool(at(99), [school])).toBe(true);
    expect(isNearSchool(at(101), [school])).toBe(false);
    expect(isNearSchool({ lat: 40.4005, lng: -3.699 }, [school])).toBe(true);
  });

  it('counts a playground point within 100 m', () => {
    const playground = { minLat: 40.5, maxLat: 40.5, minLng: -3.7, maxLng: -3.7 };
    expect(isNearSchool(north({ lat: 40.5, lng: -3.7 }, 99), [playground])).toBe(true);
    expect(isNearSchool(north({ lat: 40.5, lng: -3.7 }, 101), [playground])).toBe(false);
    expect(isNearSchool(POINT, [])).toBe(false);
  });
});

describe('matching a venue with the spots', () => {
  const spot = (over: Record<string, unknown> = {}) => ({
    id: 's1',
    type: 'BAR_CLUB',
    name: 'Bar Uno',
    status: 'LIVE',
    ...POINT,
    ...over,
  });
  const venue = { ...POINT, name: 'Bar Uno', kind: 'BAR_CLUB' };

  it('matches within 75 m and not beyond it', () => {
    expect(matchingSpots(venue, [spot(north(POINT, 74))])).toHaveLength(1);
    expect(matchingSpots(venue, [spot(north(POINT, 76))])).toHaveLength(0);
  });

  it('does not match a different kind, unless one is OTHER', () => {
    expect(matchingSpots(venue, [spot({ ...north(POINT, 74), type: 'SAUNA' })])).toHaveLength(0);
    expect(matchingSpots(venue, [spot({ ...north(POINT, 74), type: 'OTHER' })])).toHaveLength(1);
    expect(compatibleTypes('OTHER', 'BAR_CLUB')).toBe(true);
    expect(compatibleTypes('SAUNA', 'CINEMA')).toBe(false);
  });

  it('matches a name with case, accents and punctuation ignored, or one containing the other', () => {
    expect(similarNames('Café  Ñandú!', 'cafe nandu')).toBe(true);
    expect(similarNames('Eagle', 'The Eagle Bar')).toBe(true);
    expect(similarNames('Bar Uno', 'Sauna Central')).toBe(false);
    expect(similarNames('', 'Bar')).toBe(false);
  });

  it('matches a similar name by letter pairs at 0.6, not below', () => {
    expect(diceCoefficient('night', 'nacht')).toBeCloseTo(0.25, 5);
    expect(diceCoefficient('abcde', 'abcxy')).toBeCloseTo(0.5, 5);
    expect(diceCoefficient('abcdef', 'abcdxy')).toBeCloseTo(0.6, 5);
    expect(similarNames('abcdef', 'abcdxy')).toBe(true);
    expect(similarNames('abcde', 'abcxy')).toBe(false);
    expect(diceCoefficient('Bar Uno', 'bar uno')).toBe(1);
    expect(diceCoefficient('a', 'b')).toBe(0);
  });

  it('puts the nearest first', () => {
    const found = matchingSpots(venue, [
      spot({ id: 'far', ...north(POINT, 70) }),
      spot({ id: 'near', ...north(POINT, 10) }),
    ]);
    expect(found.map((entry) => entry.spot.id)).toEqual(['near', 'far']);
  });
});

/** An unedited LINKED venue made from `tags`, and its spot as the import wrote it. */
function linked(tags: Record<string, string>, over: Partial<UpdateVenue> = {}) {
  const made = candidate(tags);
  const fields = candidateFields(made);
  const venue: UpdateVenue = {
    osmVersion: 1,
    tags: made.tags,
    lat: made.lat,
    lng: made.lng,
    merged: false,
    osmFields: ['name', 'type', 'city', 'position', 'hours', 'website', 'tags'],
    anchor: { lat: made.lat, lng: made.lng },
    appliedHash: null,
    change: 'NONE',
    incomingVersion: null,
    ...over,
  };
  venue.appliedHash = appliedHash(fields, venue.osmFields, venue.merged);
  const spot: UpdateSpot = { status: 'PENDING', fields };
  return { venue, spot };
}

function newer(tags: Record<string, string>, version: number, over: Partial<OsmElement> = {}) {
  return candidate(tags, { version, ...over });
}

describe('updating a known venue', () => {
  it('only notes a sighting of the same version', () => {
    const { venue, spot } = linked(BAR);
    expect(decideUpdate(venue, spot, newer(BAR, 1))).toEqual({ action: 'seen' });
  });

  it('applies ACCESSIBLE by itself on an unedited spot', () => {
    const { venue, spot } = linked(BAR);
    const decision = decideUpdate(venue, spot, newer({ ...BAR, wheelchair: 'yes' }, 2));
    expect(decision).toMatchObject({
      action: 'update',
      applied: { accessible: true },
      flagged: [],
      unedited: true,
    });
    expect(decision).toHaveProperty('next.tags', ['INDOOR', 'ACCESSIBLE']);
  });

  it('flags a change of hours, name, kind, city or website, and applies none of them', () => {
    const base = { ...BAR, 'addr:city': 'Madrid' };
    const { venue, spot } = linked(base);
    const cases: [Record<string, string>, OsmField][] = [
      [{ ...base, opening_hours: 'Mo-Fr 09:00-18:00' }, 'hours'],
      [{ ...base, name: 'Bar Dos' }, 'name'],
      [{ ...base, amenity: 'cinema' }, 'type'],
      [{ ...base, 'addr:city': 'Getafe' }, 'city'],
      [{ ...base, website: 'https://barx.es/' }, 'website'],
    ];
    for (const [tags, field] of cases) {
      const decision = decideUpdate(venue, spot, newer(tags, 2));
      expect(decision.action).toBe('update');
      if (decision.action !== 'update') continue;
      expect(decision.flagged).toContain(field);
      expect(decision.applied.accessible).toBeUndefined();
      expect(decision.applied.position).toBeUndefined();
    }
  });

  it('flags a newer opening_hours that fails the checks too', () => {
    const { venue, spot } = linked(BAR);
    const decision = decideUpdate(
      venue,
      spot,
      newer({ ...BAR, opening_hours: 'call 555 123 456' }, 2),
    );
    expect(decision).toMatchObject({ action: 'update', flagged: ['hours'] });
  });

  it('applies a pin move of 25 m and flags one of 26 m, measured from the anchor', () => {
    const { venue, spot } = linked(BAR);
    const moved = (meters: number) => {
      const to = north(POINT, meters);
      return newer(BAR, 2, { lat: to.lat, lng: to.lng });
    };
    expect(decideUpdate(venue, spot, moved(24.9))).toMatchObject({
      action: 'update',
      flagged: [],
    });
    expect(decideUpdate(venue, spot, moved(25.2))).toMatchObject({
      action: 'update',
      flagged: ['position'],
    });
  });

  it('measures moves from the approved position, so small moves cannot add up', () => {
    const first = linked(BAR);
    let venue = first.venue;
    let current = first.spot;
    const flagged: boolean[] = [];
    let version = 1;
    for (const meters of [10, 20, 30, 40, 50]) {
      version += 1;
      const target = north(POINT, meters);
      const incoming = newer(BAR, version, { lat: target.lat, lng: target.lng });
      const decision = decideUpdate(venue, current, incoming);
      expect(decision.action).toBe('update');
      if (decision.action !== 'update') continue;
      flagged.push(decision.flagged.length > 0);
      if (decision.flagged.length === 0) {
        // What the job writes: the new position, version and hash. The anchor stays.
        current = { ...current, fields: decision.next };
        venue = {
          ...venue,
          osmVersion: version,
          lat: incoming.lat,
          lng: incoming.lng,
          tags: incoming.tags,
          appliedHash: appliedHash(decision.next, venue.osmFields, false),
        };
      } else {
        venue = { ...venue, osmVersion: version };
      }
    }
    // Each version is 10 m farther from the approved position: 10 and 20 m apply, the rest flag.
    expect(flagged).toEqual([false, false, true, true, true]);
  });

  it('never overwrites a spot the team edited: everything that changed is flagged', () => {
    const { venue, spot } = linked(BAR);
    const edited: UpdateSpot = { ...spot, fields: { ...spot.fields, name: 'Bar Uno (corrected)' } };
    const decision = decideUpdate(venue, edited, newer({ ...BAR, wheelchair: 'yes' }, 2));
    expect(decision).toMatchObject({
      action: 'update',
      applied: {},
      flagged: ['tags'],
      unedited: false,
    });
    const moved = north(POINT, 5);
    expect(
      decideUpdate(venue, edited, newer(BAR, 2, { lat: moved.lat, lng: moved.lng })),
    ).toMatchObject({ applied: {}, flagged: ['position'] });
  });

  it('takes a newer version with nothing that matters as a refresh', () => {
    const { venue, spot } = linked(BAR);
    expect(decideUpdate(venue, spot, newer({ ...BAR, wheelchair: 'no' }, 2))).toEqual({
      action: 'refresh',
    });
  });

  it('leaves a rejected, hidden or removed spot alone', () => {
    const { venue, spot } = linked(BAR);
    for (const status of ['REJECTED', 'HIDDEN', 'REMOVED']) {
      expect(
        decideUpdate(venue, { ...spot, status }, newer({ ...BAR, name: 'Bar Dos' }, 2)),
      ).toEqual({ action: 'refresh' });
    }
  });

  it('does not flag again a change already waiting for the same version', () => {
    const { venue, spot } = linked(BAR, { change: 'CHANGED', incomingVersion: 2 });
    expect(decideUpdate(venue, spot, newer({ ...BAR, name: 'Bar Dos' }, 2))).toEqual({
      action: 'seen',
    });
    expect(decideUpdate(venue, spot, newer({ ...BAR, name: 'Bar Dos' }, 3)).action).toBe('update');
  });

  it('ignores, on a merged spot, a change to a field the merge did not fill', () => {
    const { venue, spot } = linked(BAR, { merged: true, osmFields: ['website'] });
    const decision = decideUpdate(
      venue,
      spot,
      newer({ ...BAR, name: 'Bar Dos', wheelchair: 'yes' }, 2),
    );
    expect(decision).toEqual({ action: 'refresh' });
  });

  it('keeps the hash of the owned fields only', () => {
    const fields = candidateFields(candidate());
    const owned: OsmField[] = ['name', 'type', 'tags'];
    const full = appliedHash(fields, owned, false);
    expect(appliedHash({ ...fields, city: 'Elsewhere' }, owned, false)).toBe(full);
    expect(appliedHash({ ...fields, name: 'Other' }, owned, false)).not.toBe(full);
    expect(full).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rebuilds a candidate from the tags a row stores', () => {
    const made = candidate({ ...BAR, 'addr:city': 'Getafe', website: 'https://barx.es/' });
    const again = candidateFromStored(made.tags, POINT);
    expect(again && candidateFields(again)).toEqual(candidateFields(made));
  });
});

describe('the run rules', () => {
  it('trusts a run at exactly half of the last good count and not below', () => {
    expect(isShrunk({ a: 50 }, { a: 100 })).toBe(false);
    expect(isShrunk({ a: 49 }, { a: 100 })).toBe(true);
    expect(isShrunk({ a: 0 }, { a: 1 })).toBe(true);
    expect(isShrunk({ a: 0 }, { a: 0 })).toBe(false);
    expect(isShrunk({ a: 5 }, null)).toBe(false);
  });

  it('fails the whole run when one of several files shrank', () => {
    expect(isShrunk({ a: 100, b: 10 }, { a: 100, b: 100 })).toBe(true);
    expect(isShrunk({ a: 100, b: 60 }, { a: 100, b: 100 })).toBe(false);
    expect(isShrunk({ a: 100, c: 1 }, { a: 100 })).toBe(false);
  });

  it('waits 24 hours between real runs of a country', () => {
    const day = 24 * 60 * 60 * 1000;
    const last = new Date('2026-12-01T10:00:00Z');
    expect(runTooSoon(null, last, day)).toBe(false);
    expect(runTooSoon(last, new Date(last.getTime() + day - 1), day)).toBe(true);
    expect(runTooSoon(last, new Date(last.getTime() + day), day)).toBe(false);
  });

  it('follows at most three redirects, https only, to the base host or a listed mirror', () => {
    const start = new URL('https://download.example/europe/spain-latest.osm.pbf');
    const hop = (location: string, hops: number, mirrors: string[] = []) =>
      nextHop(start, location, hops, 'download.example', mirrors, 3);
    expect(hop('/europe/spain/spain-latest.osm.pbf', 0)).toEqual({
      url: new URL('https://download.example/europe/spain/spain-latest.osm.pbf'),
    });
    expect(hop('/x', 2)).toHaveProperty('url');
    expect(hop('/x', 3)).toEqual({ error: 'HOPS' });
    expect(hop('http://download.example/x', 0)).toEqual({ error: 'SCHEME' });
    expect(hop('https://evil.example/x', 0)).toEqual({ error: 'HOST' });
    expect(hop('https://mirror.example/x', 0, ['mirror.example'])).toHaveProperty('url');
    expect(hop('https://user:pw@download.example/x', 0)).toEqual({ error: 'HOST' });
    expect(hop('https://download.example.evil.example/x', 0)).toEqual({ error: 'HOST' });
  });

  it('only imports countries of the places list', async () => {
    const { PLACE_COUNTRIES } = await import('../../../common/countries.js');
    for (const code of Object.keys(OSM_COUNTRY_FILES)) {
      expect(PLACE_COUNTRIES as readonly string[]).toContain(code);
    }
  });
});

describe('what a run may take of a newer version', () => {
  it('keeps the website the row had and never takes a new one', () => {
    const incoming = { name: 'Bar', website: 'https://new.example/' };
    expect(withAcceptedWebsite({ website: 'https://old.example/' }, incoming)).toEqual({
      name: 'Bar',
      website: 'https://old.example/',
    });
    expect(withAcceptedWebsite({ name: 'Bar' }, incoming)).toEqual({ name: 'Bar' });
    expect(withAcceptedWebsite(null, incoming)).toEqual({ name: 'Bar' });
    expect(withAcceptedWebsite({ website: '' }, incoming)).toEqual({ name: 'Bar' });
  });

  it('counts the largest extract when the server did not say the size', () => {
    expect(requiredDownloadBytes(1234)).toBe(1234);
    expect(requiredDownloadBytes(null)).toBe(OSM_MAX_EXTRACT_BYTES);
    expect(OSM_MAX_EXTRACT_BYTES).toBe(4 * 1024 ** 3);
  });

  it('leaves no country whose file is shared with another', () => {
    expect(OSM_COUNTRY_FILES['DO']).toBeUndefined();
    expect(OSM_COUNTRY_FILES['ES']).toBeDefined();
  });

  it('allows a run an hour, enough for a 2 GB extract at 1 MB/s', () => {
    expect(OSM_RUN_TIMEOUT_MS).toBeGreaterThanOrEqual((2048 / 1) * 1000 + 20 * 60 * 1000);
  });
});
