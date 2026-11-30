import { describe, expect, it } from 'vitest';
import { WORLD_VIEW } from './cruising';
import {
  boundsCenter,
  boundsOf,
  clusterSpots,
  BIG_GROUP_PX,
  createViewMemory,
  clearStoredView,
  GROUP_PX,
  SINGLE_TARGET_PX,
  worldTurn,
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

  const city = {
    madrid: spot('madrid', 40.42, -3.7),
    berlin: spot('berlin', 52.52, 13.4),
    sydney: spot('sydney', -33.87, 151.21),
    sanFrancisco: spot('sf', 37.77, -122.42),
    newYork: spot('ny', 40.71, -74.0),
    saoPaulo: spot('sp', -23.55, -46.63),
  };

  it('keeps the plain box unless the wrapped one is clearly narrower', () => {
    // Madrid, Berlin and Sydney: the long way round is 4° shorter, not half.
    const europeToSydney = boundsOf([city.madrid, city.berlin, city.sydney])!;
    expect(europeToSydney.west).toBeCloseTo(-3.7);
    expect(europeToSydney.east).toBeCloseTo(151.21);
    // The Americas and Sydney: wrapped is 87° against 273°.
    const pacific = boundsOf([city.sanFrancisco, city.sydney])!;
    expect(pacific.west).toBeCloseTo(151.21);
    expect(pacific.east).toBeCloseTo(360 - 122.42);
    // New York, São Paulo, Madrid: nowhere near the seam.
    const atlantic = boundsOf([city.newYork, city.saoPaulo, city.madrid])!;
    expect(atlantic.west).toBeCloseTo(-74);
    expect(atlantic.east).toBeCloseTo(-3.7);
  });

  it('wraps a group of islands on both sides of the seam', () => {
    const fiji = boundsOf([
      spot('a', -17, 178.4),
      spot('b', -16.8, 179.95),
      spot('c', -16.8, -179.9),
    ])!;
    expect(fiji.west).toBeCloseTo(178.4);
    expect(fiji.east).toBeCloseTo(180.1);
    // With Madrid too, the wrapped box is not under 40%: the plain one.
    const all = boundsOf([city.madrid, spot('c', -16.8, -179.9), spot('b', -16.8, 179.95)])!;
    expect(all.west).toBeCloseTo(-179.9);
    expect(all.east).toBeCloseTo(179.95);
  });

  it('takes the narrow box across the antimeridian', () => {
    const box = boundsOf([spot('a', -17, 179), spot('b', -13, -172)]);
    expect(box).toEqual({ south: -17, west: 179, north: -13, east: 188 });
    expect(boundsCenter(box!)[1]).toBeCloseTo(-176.5);
  });
});

describe('worldTurn', () => {
  it('puts a longitude in the world copy nearest the centre', () => {
    expect(worldTurn(179.9, -178)).toBe(-360);
    expect(worldTurn(-179.9, 178)).toBe(360);
    expect(worldTurn(10, 20)).toBe(0);
    expect(worldTurn(-3.7, 0)).toBe(0);
    expect(worldTurn(170, 190)).toBe(0);
    expect(worldTurn(-170, 190)).toBe(360);
    expect(Object.is(worldTurn(10, 10), 0)).toBe(true);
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

describe('the memory of the view', () => {
  function fakeStorage() {
    const data = new Map<string, string>();
    return {
      data,
      setItem: (key: string, value: string) => void data.set(key, value),
      removeItem: (key: string) => void data.delete(key),
    };
  }

  it('remembers until "Locate me", clears what was kept and writes nothing after it', () => {
    const storage = fakeStorage();
    const memory = createViewMemory(storage);
    memory.remember({ lat: 40, lng: -3, zoom: 8 });
    expect(storage.data.has(VIEW_STORAGE_KEY)).toBe(true);
    memory.suspend();
    expect(storage.data.has(VIEW_STORAGE_KEY)).toBe(false);
    // The pans and zooms after it all derive from the device's position.
    memory.remember({ lat: 40.41, lng: -3.7, zoom: 13 });
    memory.remember({ lat: 40.42, lng: -3.71, zoom: 14 });
    expect(storage.data.size).toBe(0);
    // A search result is a view of its own again.
    memory.resume();
    memory.remember({ lat: 48.85, lng: 2.35, zoom: 11 });
    expect(storage.data.has(VIEW_STORAGE_KEY)).toBe(true);
  });

  it('survives a storage that throws', () => {
    const blocked = {
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    };
    const memory = createViewMemory(blocked);
    expect(() => memory.remember({ lat: 1, lng: 1, zoom: 3 })).not.toThrow();
    expect(() => memory.suspend()).not.toThrow();
    expect(() => clearStoredView(blocked)).not.toThrow();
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

  it('keeps every target clear of the next: a single reaches 48 px, a group 44 or 52', () => {
    const spots = Array.from({ length: 300 }, (_, i) =>
      spot(`s${i}`, 40 + ((i * 17) % 50) / 100, -4 + ((i * 29) % 50) / 100),
    );
    const width = (item: ClusterItem<{ id: string }>) =>
      item.kind === 'single' ? SINGLE_TARGET_PX : item.count >= 100 ? BIG_GROUP_PX : GROUP_PX;
    for (const zoom of [6, 8, 10, 12]) {
      const items = clusterSpots(spots, zoom);
      for (let i = 0; i < items.length; i += 1) {
        for (let j = i + 1; j < items.length; j += 1) {
          const a = projectMercator(items[i]!.lat, items[i]!.lng, zoom);
          const b = projectMercator(items[j]!.lat, items[j]!.lng, zoom);
          expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(
            (width(items[i]!) + width(items[j]!)) / 2 - 1,
          );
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
