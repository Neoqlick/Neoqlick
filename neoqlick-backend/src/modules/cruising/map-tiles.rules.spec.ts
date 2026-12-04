import { describe, expect, it } from 'vitest';
import {
  growBbox,
  keepSeconds,
  networkPrefix,
  parseTile,
  periodEnds,
  redactSecrets,
  tileBounds,
  tileTouches,
  UpstreamPacer,
  usagePeriods,
} from './map-tiles.rules.js';

describe('parseTile', () => {
  it('takes zoom 1 to 18 and a tile inside the grid', () => {
    expect(parseTile('1', '0', '1')).toEqual({ z: 1, x: 0, y: 1 });
    expect(parseTile('18', '262143', '262143')).toEqual({ z: 18, x: 262143, y: 262143 });
  });

  it('refuses zoom 0 and 19, a tile past the grid, and anything that is not a whole number', () => {
    for (const [z, x, y] of [
      ['0', '0', '0'],
      ['19', '0', '0'],
      ['1', '2', '0'],
      ['1', '0', '2'],
      ['-1', '0', '0'],
      ['2', '1.5', '0'],
      ['2', '1e1', '0'],
      ['2', ' 1', '0'],
      ['2', '0x1', '0'],
      ['2', '', '0'],
      ['2', '123456789', '0'],
    ] as const) {
      expect(parseTile(z, x, y), `${z}/${x}/${y}`).toBeNull();
    }
  });
});

describe('tile boxes', () => {
  it('knows the edges of the world tile and of a known city tile', () => {
    const world = tileBounds({ z: 1, x: 0, y: 0 });
    expect(world.minLng).toBe(-180);
    expect(world.maxLng).toBe(0);
    expect(world.minLat).toBeCloseTo(0, 6);
    expect(world.maxLat).toBeCloseTo(85.0511, 3);
    const box = { minLng: 2.1, minLat: 41.3, maxLng: 2.2, maxLat: 41.4 };
    expect(tileTouches({ z: 10, x: 518, y: 382 }, box)).toBe(true);
    expect(tileTouches({ z: 10, x: 530, y: 382 }, box)).toBe(false);
    expect(tileTouches({ z: 10, x: 518, y: 400 }, box)).toBe(false);
  });

  it('a box that only shares an edge with a tile does not touch it', () => {
    const edges = tileBounds({ z: 4, x: 8, y: 5 });
    const outside = {
      minLng: edges.maxLng,
      maxLng: edges.maxLng + 1,
      minLat: edges.minLat,
      maxLat: edges.maxLat,
    };
    expect(tileTouches({ z: 4, x: 8, y: 5 }, outside)).toBe(false);
  });

  it('grows a box on every side and stays inside the world', () => {
    expect(growBbox({ minLng: 2, minLat: 41, maxLng: 3, maxLat: 42 }, 0.5)).toEqual({
      minLng: 1.5,
      minLat: 40.5,
      maxLng: 3.5,
      maxLat: 42.5,
    });
    expect(growBbox({ minLng: -179.9, minLat: -89.9, maxLng: 179.9, maxLat: 89.9 }, 0.5)).toEqual({
      minLng: -180,
      minLat: -90,
      maxLng: 180,
      maxLat: 90,
    });
  });
});

describe('networkPrefix', () => {
  it('is the /24 of an IPv4 address, whether or not it comes IPv4-mapped', () => {
    expect(networkPrefix('203.0.113.5')).toBe('4:203.0.113');
    expect(networkPrefix('203.0.113.250')).toBe('4:203.0.113');
    expect(networkPrefix('::ffff:203.0.113.5')).toBe('4:203.0.113');
    expect(networkPrefix('203.0.114.5')).not.toBe(networkPrefix('203.0.113.5'));
  });

  it('is the /48 of an IPv6 address, however it is written', () => {
    const a = networkPrefix('2001:db8:abcd:1::1');
    expect(a).toBe('6:2001:0db8:abcd');
    expect(networkPrefix('2001:DB8:ABCD:ffff:1:2:3:4')).toBe(a);
    expect(networkPrefix('2001:db8:abcd::')).toBe(a);
    expect(networkPrefix('2001:db8:abce::1')).not.toBe(a);
    expect(networkPrefix('::1')).toBe('6:0000:0000:0000');
  });

  it('is null for anything else', () => {
    expect(networkPrefix(undefined)).toBeNull();
    expect(networkPrefix('')).toBeNull();
    expect(networkPrefix('not an ip')).toBeNull();
    expect(networkPrefix('1.2.3')).toBeNull();
    expect(networkPrefix('1:2:3:4:5:6:7:8:9')).toBeNull();
  });
});

describe('usage periods', () => {
  it('keys the counters by UTC day and month', () => {
    expect(usagePeriods(new Date('2026-12-04T23:59:59Z'))).toEqual({
      day: '2026-12-04',
      month: '2026-12',
    });
    expect(usagePeriods(new Date('2026-12-05T00:00:00Z')).day).toBe('2026-12-05');
  });

  it('ends the day at the next UTC midnight and the month on the first', () => {
    const ends = periodEnds(new Date('2026-12-31T10:00:00Z'));
    expect(new Date(ends.day).toISOString()).toBe('2027-01-01T00:00:00.000Z');
    expect(new Date(ends.month).toISOString()).toBe('2027-01-01T00:00:00.000Z');
    expect(new Date(periodEnds(new Date('2026-02-10T10:00:00Z')).month).toISOString()).toBe(
      '2026-03-01T00:00:00.000Z',
    );
  });
});

describe('keepSeconds (Esri Cache-Control)', () => {
  it('reads max-age, prefers s-maxage and takes off the Age', () => {
    expect(keepSeconds('public, max-age=3600', null)).toBe(3600);
    expect(keepSeconds('public, max-age=3600, s-maxage=600', null)).toBe(600);
    expect(keepSeconds('max-age=3600', '100')).toBe(3500);
    expect(keepSeconds('max-age=60', '100')).toBe(0);
  });

  it('is 0 when it says not to keep, or says nothing usable', () => {
    for (const header of [
      null,
      '',
      'no-store',
      'no-cache',
      'private, max-age=100',
      'max-age=abc',
      'max-age=-5',
      'public',
    ]) {
      expect(keepSeconds(header, null)).toBe(0);
    }
  });
});

describe('redactSecrets', () => {
  it('hides the key and any token query value', () => {
    const text = 'GET https://x/y?token=SECRET123&f=1 failed with SECRET123 and ?token=OTHER';
    const out = redactSecrets(text, 'SECRET123');
    expect(out).not.toContain('SECRET123');
    expect(out).not.toContain('OTHER');
    expect(out).toContain('f=1');
  });
});

describe('UpstreamPacer', () => {
  it('gives one slot every 50 ms at 20 a second and refuses past the wait it allows', () => {
    const pacer = new UpstreamPacer(20, 200);
    expect(pacer.reserve(1000)).toBe(0);
    expect(pacer.reserve(1000)).toBe(50);
    expect(pacer.reserve(1000)).toBe(100);
    expect(pacer.reserve(1000)).toBe(150);
    expect(pacer.reserve(1000)).toBe(200);
    expect(pacer.reserve(1000)).toBeNull();
    // A refused request takes no slot: a moment later there is room again.
    expect(pacer.reserve(1100)).toBe(150);
  });
});
