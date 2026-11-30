import { describe, expect, it } from 'vitest';
import { WORLD_VIEW } from './cruising';
import {
  boundsCenter,
  boundsOf,
  clusterSpots,
  CLUSTER_MIN_GAP_PX,
  parseStoredView,
  pickInitialView,
  projectMercator,
  readStoredView,
  serializeView,
  VIEW_STORAGE_KEY,
  writeStoredView,
  type ClusterItem,
} from './cruising-map';

const spot = (id: string, lat: number, lng: number) => ({ id, lat, lng });

describe('boundsOf', () => {
  it('is null without a valid point', () => {
    expect(boundsOf([])).toBeNull();
    expect(boundsOf([{ lat: Number.NaN, lng: 0 }])).toBeNull();
    expect(boundsOf([{ lat: 95, lng: 0 }])).toBeNull();
  });

  it('boxes the points', () => {
    expect(boundsOf([spot('a', 40, -3), spot('b', 41, 2), spot('c', 38, 0)])).toEqual({
      south: 38,
      west: -3,
      north: 41,
      east: 2,
    });
    expect(boundsOf([spot('a', 10, 20)])).toEqual({ south: 10, west: 20, north: 10, east: 20 });
  });

  it('takes the narrow box across the antimeridian', () => {
    const box = boundsOf([spot('a', -17, 179), spot('b', -13, -172)]);
    expect(box).toEqual({ south: -17, west: 179, north: -13, east: 188 });
    expect(boundsCenter(box!)[1]).toBeCloseTo(-176.5);
  });
});

describe('the first view', () => {
  const live = { south: 36, west: -9, north: 43, east: 3 };
  const fromBounds = { ...WORLD_VIEW, center: [39.5, -3] as [number, number], bounds: live };

  it('keeps the address when it asked for a view', () => {
    const asked = { center: [1, 2] as [number, number], zoom: 9, located: true };
    expect(pickInitialView(asked, { lat: 5, lng: 5, zoom: 5 })).toBe(asked);
  });

  it('then the last view of the tab, then the spots, then the world', () => {
    const stored = { lat: 48.8, lng: 2.3, zoom: 11 };
    expect(pickInitialView(fromBounds, stored)).toEqual({
      center: [48.8, 2.3],
      zoom: 11,
      located: false,
      bounds: null,
    });
    const spots = pickInitialView(fromBounds, null);
    expect(spots.bounds).toEqual(live);
    expect(spots.located).toBe(false);
    expect(pickInitialView(WORLD_VIEW, null)).toBe(WORLD_VIEW);
  });

  it('reads a stored view only when it is a place on the map', () => {
    expect(parseStoredView('{"lat":40.4,"lng":-3.7,"zoom":12}')).toEqual({
      lat: 40.4,
      lng: -3.7,
      zoom: 12,
    });
    for (const bad of [
      null,
      undefined,
      '',
      'nope',
      '[]',
      'null',
      '{"lat":"40","lng":1,"zoom":3}',
      '{"lat":95,"lng":1,"zoom":3}',
      '{"lat":1,"lng":181,"zoom":3}',
      '{"lat":1,"lng":1,"zoom":1}',
      '{"lat":1,"lng":1,"zoom":99}',
      '{"lat":1,"lng":1}',
    ]) {
      expect(parseStoredView(bad)).toBeNull();
    }
  });

  it('round-trips through a storage and survives one that throws', () => {
    const data = new Map<string, string>();
    const storage = {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
    };
    writeStoredView({ lat: 40.416775, lng: -3.70379, zoom: 13 }, storage);
    expect(data.has(VIEW_STORAGE_KEY)).toBe(true);
    expect(readStoredView(storage)).toEqual({ lat: 40.41678, lng: -3.70379, zoom: 13 });
    data.set(VIEW_STORAGE_KEY, '{broken');
    expect(readStoredView(storage)).toBeNull();

    const blocked = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(readStoredView(blocked)).toBeNull();
    expect(() => writeStoredView({ lat: 1, lng: 1, zoom: 3 }, blocked)).not.toThrow();
    expect(serializeView({ lat: 1, lng: 190, zoom: 3 })).toContain('-170');
  });
});

describe('clusterSpots', () => {
  const total = (items: ClusterItem<{ id: string }>[]) =>
    items.reduce((sum, item) => sum + (item.kind === 'group' ? item.count : 1), 0);

  it('leaves far spots alone and groups close ones', () => {
    const items = clusterSpots(
      [spot('a', 40.4, -3.7), spot('b', 40.41, -3.71), spot('c', 51.5, -0.1)],
      5,
    );
    expect(items.map((item) => item.kind).sort()).toEqual(['group', 'single']);
    const group = items.find((item) => item.kind === 'group');
    expect(group?.kind === 'group' && group.count).toBe(2);
    expect(group?.kind === 'group' && group.spots.map((s) => s.id)).toEqual(['a', 'b']);
  });

  it('is stable: the order of the input changes nothing', () => {
    const spots = Array.from({ length: 60 }, (_, i) =>
      spot(`s${String(i).padStart(2, '0')}`, 40 + (i % 7) * 0.05, -3 + Math.floor(i / 7) * 0.05),
    );
    const a = clusterSpots(spots, 8);
    const b = clusterSpots([...spots].reverse(), 8);
    expect(b).toEqual(a);
    expect(clusterSpots(spots, 8)).toEqual(a);
  });

  it('never loses or repeats a spot, and ignores a repeated id', () => {
    const spots = Array.from({ length: 500 }, (_, i) =>
      spot(`s${i}`, 36 + ((i * 7) % 100) / 10, -9 + ((i * 13) % 140) / 10),
    );
    for (const zoom of [2, 5, 9, 14, 19]) {
      expect(total(clusterSpots(spots, zoom))).toBe(500);
    }
    expect(total(clusterSpots([spot('a', 1, 1), spot('a', 1, 1)], 5))).toBe(1);
  });

  it('keeps every marker a group-width apart', () => {
    const spots = Array.from({ length: 300 }, (_, i) =>
      spot(`s${i}`, 40 + ((i * 17) % 50) / 100, -4 + ((i * 29) % 50) / 100),
    );
    for (const zoom of [6, 8, 10, 12]) {
      const items = clusterSpots(spots, zoom);
      for (let i = 0; i < items.length; i += 1) {
        for (let j = i + 1; j < items.length; j += 1) {
          const a = projectMercator(items[i]!.lat, items[i]!.lng, zoom);
          const b = projectMercator(items[j]!.lat, items[j]!.lng, zoom);
          expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(CLUSTER_MIN_GAP_PX - 1);
        }
      }
    }
  });

  it('groups across the antimeridian and boxes them the short way', () => {
    const items = clusterSpots([spot('a', -17.7, 179.95), spot('b', -17.7, -179.95)], 4);
    expect(items).toHaveLength(1);
    const group = items[0]!;
    expect(group.kind).toBe('group');
    if (group.kind !== 'group') return;
    expect(group.bounds.west).toBeCloseTo(179.95);
    expect(group.bounds.east).toBeCloseTo(180.05);
    expect(Math.abs(group.lng)).toBeGreaterThan(179.9);
  });

  it('marks places at the same coordinates as a stack to list, at any zoom', () => {
    const same = [spot('a', 40.4, -3.7), spot('b', 40.4, -3.7), spot('c', 40.4, -3.7)];
    for (const zoom of [3, 12, 19]) {
      const items = clusterSpots(same, zoom);
      expect(items).toHaveLength(1);
      const group = items[0]!;
      expect(group.kind === 'group' && group.stack && group.count).toBe(3);
    }
  });

  it('keeps zooming for groups that zooming can split, until the closest zoom', () => {
    const near = [spot('a', 40.4, -3.7), spot('b', 40.45, -3.7)];
    const low = clusterSpots(near, 6)[0]!;
    expect(low.kind === 'group' && low.stack).toBe(false);
    expect(clusterSpots(near, 6, { maxZoom: 6 })[0]).toMatchObject({ kind: 'group', stack: true });
    // At the closest zoom a group of nearby but different spots is a list, not a dead button.
    const close = [spot('a', 40.4, -3.7), spot('b', 40.40001, -3.70001)];
    expect(clusterSpots(close, 19)[0]).toMatchObject({ kind: 'group', stack: true });
  });

  it('handles nothing, one spot and bad coordinates', () => {
    expect(clusterSpots([], 5)).toEqual([]);
    expect(clusterSpots([spot('a', Number.NaN, 0)], 5)).toEqual([]);
    expect(clusterSpots([spot('a', 1, 2)], 5)).toEqual([
      { kind: 'single', id: 'a', lat: 1, lng: 2, spot: spot('a', 1, 2) },
    ]);
  });
});
