import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { WORLD_VIEW, type CruisingSpotType, type MapBounds } from '@/lib/cruising';
import { FIT_MAX_ZOOM, FIT_MIN_ZOOM, MAP_MAX_ZOOM, MAP_MIN_ZOOM } from '@/lib/cruising-map';
import {
  isPausedResponse,
  MAP_TOKEN_REFRESH_MS,
  readStoredLayer,
  retryDelaySeconds,
  SATELLITE_ATTRIBUTION,
  SATELLITE_MAX_ZOOM,
  tokenBounds,
  writeStoredLayer,
  type MapLayerName,
  type MapTokenResponse,
  type SatelliteConfig,
} from '@/lib/cruising-satellite';
import styles from './Cruising.module.css';

/**
 * What Cruising's Leaflet maps (the big one, a city's and a spot's) share. Only ever loaded in the
 * browser, by a dynamic import with `ssr: false` (Leaflet reads `window`), and only on the pages
 * that show a map. Leaflet comes from npm: no CDN.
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

/** The control's texts, from the page's language. */
export type SatelliteLabels = {
  /** The group's name for assistive technology. */
  group: string;
  map: string;
  satellite: string;
  /** Shown in a polite live region when satellite pauses under an open map. */
  paused: string;
  /** Shown when satellite cannot be had for another reason (a failed refresh, a refused token). */
  unavailable: string;
};

/** What a map needs to offer Satellite: the page's token and routes, and the control's texts. */
export type SatelliteSetup = { config: SatelliteConfig; labels: SatelliteLabels };

/** How soon a tile error is looked at again (the probe asks the route why the tile failed). */
const PROBE_EVERY_MS = 10_000;
/** A failed refresh is tried again after this long. */
const RETRY_MS = 60_000;

/** The same tile's address with another token. */
function withToken(src: string, token: string): string {
  const url = new URL(src, window.location.href);
  url.searchParams.set('t', token);
  return `${url.pathname}${url.search}`;
}

function satelliteUrl(config: SatelliteConfig, token: string): string {
  return `${config.tileBase}/{z}/{x}/{y}?t=${encodeURIComponent(token)}`;
}

async function askForToken(config: SatelliteConfig): Promise<MapTokenResponse | null> {
  try {
    const response = await fetch(config.tokenEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config.bbox ? { bbox: config.bbox } : {}),
      cache: 'no-store',
    });
    if (!response.ok) return null;
    const data = (await response.json()) as Partial<MapTokenResponse>;
    return typeof data.satellite === 'boolean' &&
      (data.satellite ? typeof data.token === 'string' : true)
      ? (data as MapTokenResponse)
      : null;
  } catch {
    return null;
  }
}

/**
 * The Map / Satellite control: two real buttons in a group (not Leaflet's layer list), a polite
 * live region for the notice, and the layers behind them. The choice is remembered on this device
 * (`nq-map-layer`) and never sent anywhere. When the route says satellite is paused, the open map
 * goes back to Map by itself and says so. Cleans up when the map is removed.
 */
function installLayerControl(map: L.Map, base: L.TileLayer, setup: SatelliteSetup): void {
  const { config, labels } = setup;
  let token = config.token;
  let issuedAt = Date.now();
  let current: MapLayerName = 'map';
  let sequence = 0;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let lastProbe = 0;
  let destroyed = false;

  /** Whether this token already had its one refresh after a 404. */
  let rescued = false;
  /** Tiles already tried once more after a plain 429. */
  const retried = new WeakSet<object>();
  /** The pending retries; cleared when the layer is left or the map is removed. */
  const retryTimers = new Set<ReturnType<typeof setTimeout>>();
  /** The tiles on screen that failed and have not loaded since: what a new token reloads. */
  const failed = new Set<HTMLImageElement>();
  /** Until when a plain 429 told the map to wait (a quota: every failing tile waits for it). */
  let quotaUntil = 0;
  /** Whether the map went back to Map by itself: the next choice of Satellite needs a new token. */
  let fellBackToMap = false;

  const area = tokenBounds(config.bbox);
  const satellite = L.tileLayer(satelliteUrl(config, token), {
    maxZoom: MAP_MAX_ZOOM,
    maxNativeZoom: SATELLITE_MAX_ZOOM,
    attribution: SATELLITE_ATTRIBUTION,
    // A city's or the health map's token serves only its box: no tile is asked for outside it.
    ...(area ? { bounds: L.latLngBounds(area) } : {}),
  });

  const box = document.createElement('div');
  box.className = styles.layerControl ?? '';
  const group = document.createElement('div');
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', labels.group);
  group.className = styles.layerGroup ?? '';
  const notice = document.createElement('p');
  notice.setAttribute('role', 'status');
  notice.setAttribute('aria-live', 'polite');
  notice.className = styles.layerNotice ?? '';

  const button = (layer: MapLayerName, text: string) => {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = text;
    element.className = styles.layerButton ?? '';
    element.addEventListener('click', () => void choose(layer, true));
    return element;
  };
  const mapButton = button('map', labels.map);
  const satelliteButton = button('satellite', labels.satellite);
  group.append(mapButton, satelliteButton);
  box.append(group, notice);

  const render = () => {
    mapButton.setAttribute('aria-pressed', String(current === 'map'));
    satelliteButton.setAttribute('aria-pressed', String(current === 'satellite'));
  };

  const control = new L.Control({ position: 'topright' });
  control.onAdd = () => {
    // Clicks and drags on the buttons must not move the map under them.
    L.DomEvent.disableClickPropagation(box);
    L.DomEvent.disableScrollPropagation(box);
    return box;
  };
  control.addTo(map);

  const clearRetries = () => {
    for (const timer of retryTimers) clearTimeout(timer);
    retryTimers.clear();
  };

  /** One more try of a tile, once, after `ms`, with the token the layer has by then. */
  const scheduleRetry = (tile: HTMLImageElement, ms: number) => {
    if (retried.has(tile)) return;
    retried.add(tile);
    const timer = setTimeout(() => {
      retryTimers.delete(timer);
      if (!destroyed && current === 'satellite') tile.src = withToken(tile.src, token);
    }, ms);
    retryTimers.add(timer);
  };

  const show = (layer: MapLayerName) => {
    if (layer === current) return;
    if (layer === 'satellite') {
      satellite.addTo(map);
      map.removeLayer(base);
    } else {
      base.addTo(map);
      map.removeLayer(satellite);
      clearRetries();
    }
    current = layer;
    render();
  };

  /** Satellite is paused: back to Map by itself, said in the live region, nothing remembered. */
  const fallBack = (text: string) => {
    sequence += 1;
    clearTimeout(refreshTimer);
    show('map');
    fellBackToMap = true;
    notice.textContent = text;
  };
  const pause = () => fallBack(labels.paused);
  /** Satellite cannot be had right now (a refresh failed or the token is refused): Map, said so. */
  const unavailable = () => fallBack(labels.unavailable);

  /** A fresh token for the layer's next tiles; 'paused' when the API no longer offers satellite. */
  const refresh = async (): Promise<'ok' | 'paused' | 'failed'> => {
    const fresh = await askForToken(config);
    if (!fresh) return 'failed';
    if (!fresh.satellite || !fresh.token) return 'paused';
    token = fresh.token;
    issuedAt = Date.now();
    rescued = false;
    satellite.setUrl(satelliteUrl(config, token), true);
    return 'ok';
  };

  const scheduleRefresh = (delay: number) => {
    clearTimeout(refreshTimer);
    if (destroyed || current !== 'satellite') return;
    refreshTimer = setTimeout(async () => {
      const result = await refresh();
      if (destroyed || current !== 'satellite') return;
      if (result === 'paused') pause();
      else scheduleRefresh(result === 'ok' ? MAP_TOKEN_REFRESH_MS : RETRY_MS);
    }, delay);
  };

  async function choose(layer: MapLayerName, remember: boolean): Promise<void> {
    sequence += 1;
    const mine = sequence;
    notice.textContent = '';
    if (layer === 'map') {
      clearTimeout(refreshTimer);
      show('map');
      if (remember) writeStoredLayer('map');
      return;
    }
    // After a fallback the visitor asks again: always with a fresh token (the old one may be the
    // very thing that was refused), and if none can be had it stays on Map, saying so.
    if (fellBackToMap || Date.now() - issuedAt >= MAP_TOKEN_REFRESH_MS) {
      const result = await refresh();
      if (destroyed || mine !== sequence) return;
      if (result === 'paused') {
        pause();
        return;
      }
      if (result === 'failed' && fellBackToMap) {
        unavailable();
        return;
      }
    }
    fellBackToMap = false;
    show('satellite');
    if (remember) writeStoredLayer('satellite');
    scheduleRefresh(Math.max(RETRY_MS, MAP_TOKEN_REFRESH_MS - (Date.now() - issuedAt)));
  }

  // A tile that fails: the browser does not say why, so the route is asked once in a while.
  // 429 + `X-Satellite: paused` is the pause; a 404 is a token that ran out (ask for another).
  satellite.on('tileerror', (event: L.TileErrorEvent) => {
    const now = Date.now();
    const tile = event.tile as HTMLImageElement;
    if (destroyed || current !== 'satellite') return;
    failed.add(tile);
    // The API already said to wait: this tile waits too, then tries once more.
    if (quotaUntil > now) {
      scheduleRetry(tile, quotaUntil - now);
      return;
    }
    if (now - lastProbe < PROBE_EVERY_MS) return;
    lastProbe = now;
    const src = tile.src;
    fetch(src, { cache: 'no-store' })
      .then(async (response) => {
        if (destroyed || current !== 'satellite') return;
        if (isPausedResponse(response.status, response.headers.get('X-Satellite'))) pause();
        else if (response.status === 429) {
          // A quota, not the pause: every tile that failed is asked for once more after the time
          // the API gives, and so is each one that fails while that time runs.
          const wait = retryDelaySeconds(response.headers.get('Retry-After')) * 1000;
          quotaUntil = Date.now() + wait;
          for (const failedTile of failed) scheduleRetry(failedTile, wait);
        } else if (response.status === 404) {
          // A token that ran out gets ONE new token; a second refusal of the same token (the tile
          // count, say) or a refresh that fails is Satellite gone for now: Map, and said so.
          if (rescued) {
            unavailable();
            return;
          }
          rescued = true;
          const result = await refresh();
          if (destroyed || current !== 'satellite') return;
          if (result === 'paused') pause();
          else if (result === 'failed') unavailable();
          else {
            // The refresh reset the flag; this token has had its one rescue. Only the tiles that
            // failed are asked for again (each one is a request to Esri), with the new token.
            rescued = true;
            for (const failedTile of failed) failedTile.src = withToken(failedTile.src, token);
            failed.clear();
          }
        }
      })
      .catch(() => undefined);
  });

  satellite.on('tileload tileunload', (event) => {
    failed.delete((event as L.TileEvent).tile as HTMLImageElement);
  });

  map.on('unload', () => {
    destroyed = true;
    clearTimeout(refreshTimer);
    clearRetries();
  });

  render();
  if (readStoredLayer() === 'satellite') void choose('satellite', false);
}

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
 * before any tile is asked for, so there is no jump), else on `center` and `zoom`. With `satellite`
 * it also offers the Map / Satellite toggle.
 */
export function createMap(
  element: HTMLElement,
  center: [number, number],
  zoom: number,
  bounds?: MapBounds | null,
  satellite?: SatelliteSetup | null,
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
  const base = L.tileLayer(TILE_URL, { maxZoom: MAP_MAX_ZOOM, attribution: TILE_ATTRIBUTION });
  base.addTo(map);
  // With no token (no key, paused or the API out of reach) the toggle is not drawn at all.
  if (satellite) installLayerControl(map, base, satellite);
  return map;
}

export { L };
