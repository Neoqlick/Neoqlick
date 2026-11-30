import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { WORLD_VIEW, type CruisingSpotType, type MapBounds } from '@/lib/cruising';
import { FIT_MAX_ZOOM, FIT_MIN_ZOOM, MAP_MAX_ZOOM, MAP_MIN_ZOOM } from '@/lib/cruising-map';
import styles from './Cruising.module.css';

/**
 * What Cruising's Leaflet maps (the big one, a city's and a spot's) share. Only ever loaded in the
 * browser, by a dynamic import with `ssr: false` (Leaflet reads `window`), and only on the pages
 * that show a map. Leaflet comes from npm: no CDN (architecture 4.15).
 */

/** OpenStreetMap's tile server; the Cruising host's CSP allows exactly this host for images. */
export const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

/** The attribution OpenStreetMap requires on every map showing its tiles. */
export const TILE_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors';

/** A letter on each marker, so the type doesn't depend on its colour alone (the legend names them). */
export const TYPE_GLYPH: Record<CruisingSpotType, string> = {
  BEACH: 'B',
  PARK: 'P',
  FOREST: 'F',
  REST_AREA: 'R',
  SAUNA: 'S',
  BAR_CLUB: 'C',
  CINEMA: 'K',
  OTHER: 'O',
};

export const MARKER_SIZE = 26;

/** A round marker in the type's colour (brand tokens, see Cruising.module.css), with its letter. */
export function spotIcon(type: CruisingSpotType): L.DivIcon {
  return L.divIcon({
    className: `${styles.marker} ${styles[`marker${type}`] ?? ''}`,
    html: TYPE_GLYPH[type],
    iconSize: [MARKER_SIZE, MARKER_SIZE],
    iconAnchor: [MARKER_SIZE / 2, MARKER_SIZE / 2],
    popupAnchor: [0, -MARKER_SIZE / 2],
  });
}

/** Whether the visitor asked for less motion: the map then moves without animating. */
export function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false;
}

/**
 * A base map with OpenStreetMap's tiles and attribution. It opens on `bounds` when given (fitted
 * before any tile is asked for, so there is no jump), else on `center` and `zoom`.
 */
export function createMap(
  element: HTMLElement,
  center: [number, number],
  zoom: number,
  bounds?: MapBounds | null,
): L.Map {
  const calm = prefersReducedMotion();
  const map = L.map(element, {
    center,
    zoom,
    minZoom: MAP_MIN_ZOOM,
    maxZoom: MAP_MAX_ZOOM,
    worldCopyJump: true,
    zoomAnimation: !calm,
    fadeAnimation: !calm,
    markerZoomAnimation: !calm,
  });
  if (bounds) {
    const box = L.latLngBounds([bounds.south, bounds.west], [bounds.north, bounds.east]);
    // Clear of the zoom buttons (top left) and the attribution (bottom).
    const paddingTopLeft = L.point(72, 112);
    const paddingBottomRight = L.point(24, 48);
    // Spots so far apart that the box needs less than zoom 3 on this screen (one far outlier, or
    // a phone): the world view says as much, and the groups say where they are.
    if (map.getBoundsZoom(box, false, paddingTopLeft.add(paddingBottomRight)) < FIT_MIN_ZOOM) {
      map.setView(WORLD_VIEW.center, WORLD_VIEW.zoom, { animate: false });
    } else {
      map.fitBounds(box, {
        animate: false,
        maxZoom: FIT_MAX_ZOOM,
        paddingTopLeft,
        paddingBottomRight,
      });
    }
  }
  L.tileLayer(TILE_URL, { maxZoom: MAP_MAX_ZOOM, attribution: TILE_ATTRIBUTION }).addTo(map);
  return map;
}

export { L };
