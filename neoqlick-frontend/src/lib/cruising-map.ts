import type { MapBounds, MapView } from './cruising';
import { WORLD_VIEW } from './cruising';

/**
 * Cruising's map, without Leaflet: where it opens and how its markers are grouped (architecture
 * 10.5.1, point 2). Pure functions, so they are tested without a browser.
 */

// ---- Bounds ----------------------------------------------------------------------------------

type Point = { lat: number; lng: number };

function wrapLng(lng: number): number {
  return ((((lng + 180) % 360) + 360) % 360) - 180;
}

/**
 * The box holding the points. Across the antimeridian a box can be narrower (Fiji and Samoa are
 * a few degrees wide, not the whole world): `west` is then positive and `east` past 180, which
 * Leaflet takes as it is. The plain box is kept unless the wrapped one is under 40% of its
 * width, so Madrid and Sydney are not drawn the long way round for being 5° nearer. Null
 * without a valid point.
 */
export function boundsOf(points: readonly Point[]): MapBounds | null {
  const valid = points.filter(
    (point) =>
      Number.isFinite(point.lat) &&
      Number.isFinite(point.lng) &&
      Math.abs(point.lat) <= 90 &&
      Math.abs(point.lng) <= 180,
  );
  if (valid.length === 0) return null;
  const lats = valid.map((point) => point.lat);
  const lngs = [...new Set(valid.map((point) => point.lng))].sort((a, b) => a - b);
  const first = lngs[0] as number;
  const last = lngs[lngs.length - 1] as number;
  const plain = last - first;
  // The widest empty stretch of longitude is the one a wrapped box leaves out.
  let gap = 0;
  let west = first;
  for (let i = 0; i < lngs.length - 1; i += 1) {
    const here = (lngs[i + 1] as number) - (lngs[i] as number);
    if (here > gap) {
      gap = here;
      west = lngs[i + 1] as number;
    }
  }
  const wrapped = 360 - gap;
  const south = Math.min(...lats);
  const north = Math.max(...lats);
  if (gap > 0 && wrapped < plain * 0.4) return { south, west, north, east: west + wrapped };
  return { south, west: first, north, east: last };
}

/**
 * The turn (−360, 0 or 360) that puts a longitude in the copy of the world nearest `centerLng`:
 * with the world repeating, a marker at 179.9° belongs at −180.1° for a view centred on −178°.
 */
export function worldTurn(lng: number, centerLng: number): number {
  const turn = Math.round((centerLng - lng) / 360) * 360;
  return turn === 0 ? 0 : turn;
}

/** The middle of a box, longitude wrapped into −180..180. */
export function boundsCenter(bounds: MapBounds): [number, number] {
  return [(bounds.south + bounds.north) / 2, wrapLng((bounds.west + bounds.east) / 2)];
}

// ---- The map's first view -----------------------------------------------------------------------

/** The last view of this browser tab, kept in sessionStorage and never sent anywhere. */
export const VIEW_STORAGE_KEY = 'neoqlick.cruising.map-view';

/** The lowest and highest zoom the map allows (`createMap` and the clustering agree). */
export const MAP_MIN_ZOOM = 2;
export const MAP_MAX_ZOOM = 19;
/** Opening on the spots never zooms in further than this: one spot would fill the screen. */
export const FIT_MAX_ZOOM = 14;
/** A box that needs less than this on the screen isn't worth fitting: the world view opens. */
export const FIT_MIN_ZOOM = 3;

export type StoredView = { lat: number; lng: number; zoom: number };

/** A stored view, or null when it is missing, not JSON or not a place on the map. */
export function parseStoredView(raw: string | null | undefined): StoredView | null {
  if (!raw) return null;
  try {
    const data: unknown = JSON.parse(raw);
    if (!data || typeof data !== 'object') return null;
    const { lat, lng, zoom } = data as Record<string, unknown>;
    if (typeof lat !== 'number' || typeof lng !== 'number' || typeof zoom !== 'number') return null;
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !Number.isFinite(zoom)) return null;
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    if (zoom < MAP_MIN_ZOOM || zoom > MAP_MAX_ZOOM) return null;
    return { lat, lng, zoom };
  } catch {
    return null;
  }
}

export function serializeView(view: StoredView): string {
  return JSON.stringify({
    lat: Number(view.lat.toFixed(5)),
    lng: Number(wrapLng(view.lng).toFixed(5)),
    zoom: view.zoom,
  });
}

/** Reads the kept view. Storage can be missing or blocked: then there is none. */
export function readStoredView(
  storage: Pick<Storage, 'getItem'> | undefined = safeStorage(),
): StoredView | null {
  try {
    return parseStoredView(storage?.getItem(VIEW_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function writeStoredView(
  view: StoredView,
  storage: Pick<Storage, 'setItem'> | undefined = safeStorage(),
): void {
  try {
    storage?.setItem(VIEW_STORAGE_KEY, serializeView(view));
  } catch {
    // Full or blocked storage: the map just doesn't remember.
  }
}

/** Forgets the kept view. */
export function clearStoredView(
  storage: Pick<Storage, 'removeItem'> | undefined = safeStorage(),
): void {
  try {
    storage?.removeItem(VIEW_STORAGE_KEY);
  } catch {
    // Blocked storage keeps nothing worth clearing.
  }
}

/**
 * What the map remembers of its view. After "Locate me" the view comes from the device's position,
 * which must never be kept: `suspend` clears the key and stops writing until `resume` (a view
 * that doesn't come from it, like a search result).
 */
export function createViewMemory(
  storage: (Pick<Storage, 'setItem'> & Pick<Storage, 'removeItem'>) | undefined = safeStorage(),
) {
  let suspended = false;
  return {
    remember(view: StoredView): void {
      if (!suspended) writeStoredView(view, storage);
    },
    suspend(): void {
      suspended = true;
      clearStoredView(storage);
    },
    resume(): void {
      suspended = false;
    },
  };
}

function safeStorage(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.sessionStorage;
  } catch {
    return undefined;
  }
}

/**
 * Where the map opens: the address's view when it asked for one, else the last view of this tab,
 * else the box of the LIVE spots the page worked out (`view.bounds`), else the world.
 */
export function pickInitialView(view: MapView, stored: StoredView | null): MapView {
  if (view.located) return view;
  if (stored) {
    return { center: [stored.lat, stored.lng], zoom: stored.zoom, located: false, bounds: null };
  }
  if (view.bounds) {
    return { ...view, center: boundsCenter(view.bounds), located: false };
  }
  return WORLD_VIEW;
}

// ---- Clustering ---------------------------------------------------------------------------------

export type SpotPoint = { id: string; lat: number; lng: number };

/** A point's place on the world at a zoom, in pixels from the top left (Web Mercator, 256 px tiles). */
export type Project = (lat: number, lng: number, zoom: number) => { x: number; y: number };

const MAX_LAT = 85.0511287798;

export const projectMercator: Project = (lat, lng, zoom) => {
  const world = 256 * 2 ** zoom;
  const clamped = Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));
  const sin = Math.sin((clamped * Math.PI) / 180);
  return {
    x: ((lng + 180) / 360) * world,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * world,
  };
};

/** The grid's cell in pixels, and the size of what a marker's target is (a single's reach is 48). */
export const CLUSTER_CELL_PX = 64;
export const SINGLE_TARGET_PX = 48;
export const GROUP_PX = 44;
export const BIG_GROUP_PX = 52;
/** A group of this many places is drawn bigger. */
export const BIG_GROUP_FROM = 100;

const sizeOf = (count: number) =>
  count === 1 ? SINGLE_TARGET_PX : count >= BIG_GROUP_FROM ? BIG_GROUP_PX : GROUP_PX;

export type ClusterSingle<T> = { kind: 'single'; id: string; lat: number; lng: number; spot: T };
export type ClusterGroup<T> = {
  kind: 'group';
  id: string;
  count: number;
  lat: number;
  lng: number;
  bounds: MapBounds;
  spots: T[];
  /**
   * Zooming can't tell its places apart (same coordinates, or the map is as close as it gets):
   * the group opens a list instead.
   */
  stack: boolean;
};
export type ClusterItem<T> = ClusterSingle<T> | ClusterGroup<T>;

export type ClusterOptions = { project?: Project; maxZoom?: number };

type Bucket<T> = { members: T[]; lat: number; lng: number; x: number; y: number };

/** The mean of some points; longitudes are unwrapped around the first so a pair across ±180 meets. */
function centroid(points: readonly Point[]): Point {
  const base = (points[0] as Point).lng;
  let lat = 0;
  let lng = 0;
  for (const point of points) {
    lat += point.lat;
    let delta = point.lng - base;
    if (delta > 180) delta -= 360;
    if (delta < -180) delta += 360;
    lng += delta;
  }
  return { lat: lat / points.length, lng: wrapLng(base + lng / points.length) };
}

/**
 * Groups the spots of a map at a zoom. Each spot falls in a cell of a grid anchored to the world
 * (so panning never regroups, and the same spots always give the same groups whatever their order),
 * the grid's seam is the middle of a column (so the antimeridian is no edge), and then markers
 * closer than a group's width are merged: no two targets overlap. A bucket of one spot stays a
 * single marker.
 */
export function clusterSpots<T extends SpotPoint>(
  spots: readonly T[],
  zoom: number,
  options: ClusterOptions = {},
): ClusterItem<T>[] {
  const project = options.project ?? projectMercator;
  const maxZoom = options.maxZoom ?? MAP_MAX_ZOOM;
  const cell = CLUSTER_CELL_PX;
  const world = 256 * 2 ** zoom;

  const seen = new Set<string>();
  const sorted = spots
    .filter((spot) => Number.isFinite(spot.lat) && Number.isFinite(spot.lng))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .filter((spot) => (seen.has(spot.id) ? false : (seen.add(spot.id), true)));

  const columns = Math.max(1, Math.round(world / cell));
  const size = world / columns;
  const grid = new Map<string, T[]>();
  for (const spot of sorted) {
    const { x, y } = project(spot.lat, spot.lng, zoom);
    // Half a cell of offset: the seam of the world sits in the middle of column 0.
    const column = Math.floor((x + size / 2) / size) % columns;
    const key = `${column}:${Math.floor(y / size)}`;
    const list = grid.get(key);
    if (list) list.push(spot);
    else grid.set(key, [spot]);
  }

  const bucket = (members: T[]): Bucket<T> => {
    const mid = centroid(members);
    return { members, ...mid, ...project(mid.lat, mid.lng, zoom) };
  };
  let buckets = [...grid.values()].map(bucket);

  // Merge what is closer than its markers are wide, again until nothing is (a merge moves the centre).
  for (let pass = 0; pass < 5 && buckets.length > 1; pass += 1) {
    const merged = mergeNear(buckets, world, bucket);
    if (merged.length === buckets.length) break;
    buckets = merged;
  }

  return buckets
    .map((entry): ClusterItem<T> => {
      const members = entry.members.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const first = members[0] as T;
      if (members.length === 1) {
        return { kind: 'single', id: first.id, lat: first.lat, lng: first.lng, spot: first };
      }
      const bounds = boundsOf(members) as MapBounds;
      const a = project(bounds.south, bounds.west, maxZoom);
      const b = project(bounds.north, bounds.east, maxZoom);
      return {
        kind: 'group',
        id: `group-${members.map((member) => member.id).join(',')}`,
        count: members.length,
        lat: entry.lat,
        lng: entry.lng,
        bounds,
        spots: members,
        stack: zoom >= maxZoom || Math.hypot(b.x - a.x, b.y - a.y) < SINGLE_TARGET_PX,
      };
    })
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** One pass: buckets whose centres are closer than their markers are wide become one. */
function mergeNear<T extends SpotPoint>(
  buckets: Bucket<T>[],
  world: number,
  rebuild: (members: T[]) => Bucket<T>,
): Bucket<T>[] {
  // Columns that divide the world exactly, none narrower than the biggest marker, so the seam
  // wraps onto a whole column and a pair at most a marker apart is in neighbouring cells.
  const columns = Math.max(1, Math.floor(world / BIG_GROUP_PX));
  const width = world / columns;
  const cells = new Map<string, number[]>();
  const cellOf = (entry: Bucket<T>) => [
    Math.floor(entry.x / width) % columns,
    Math.floor(entry.y / width),
  ];
  buckets.forEach((entry, index) => {
    const [cx, cy] = cellOf(entry) as [number, number];
    const key = `${cx}:${cy}`;
    const list = cells.get(key);
    if (list) list.push(index);
    else cells.set(key, [index]);
  });

  const parent = buckets.map((_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root] as number;
    parent[index] = root;
    return root;
  };

  buckets.forEach((entry, index) => {
    const [cx, cy] = cellOf(entry) as [number, number];
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        const near = cells.get(`${(cx + dx + columns) % columns}:${cy + dy}`);
        if (!near) continue;
        for (const other of near) {
          if (other <= index) continue;
          const candidate = buckets[other] as Bucket<T>;
          // Across the seam the world repeats: the shorter way round counts.
          const across = Math.abs(candidate.x - entry.x);
          const deltaX = Math.min(across, world - across);
          const reach = (sizeOf(entry.members.length) + sizeOf(candidate.members.length)) / 2;
          if (Math.hypot(deltaX, candidate.y - entry.y) < reach) {
            parent[find(other)] = find(index);
          }
        }
      }
    }
  });

  const groups = new Map<number, T[]>();
  buckets.forEach((entry, index) => {
    const root = find(index);
    const list = groups.get(root);
    if (list) list.push(...entry.members);
    else groups.set(root, [...entry.members]);
  });
  return [...groups.values()].map(rebuild);
}
