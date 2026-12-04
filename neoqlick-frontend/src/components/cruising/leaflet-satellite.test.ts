// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAP_LAYER_STORAGE_KEY,
  SATELLITE_ATTRIBUTION,
  type SatelliteConfig,
} from '@/lib/cruising-satellite';
import { createMap, L, TILE_ATTRIBUTION, type SatelliteSetup } from './leaflet-shared';

const config: SatelliteConfig = {
  token: 'first.token-0123456789',
  tileBase: '/es/cruising/api/satellite',
  tokenEndpoint: '/es/cruising/api/map-token',
  bbox: null,
};
const labels = {
  group: 'Map layer',
  map: 'Map',
  satellite: 'Satellite',
  paused: 'Satellite is paused for today. Showing the map.',
  unavailable: "Satellite isn't available right now. Showing the map.",
};
const setup: SatelliteSetup = { config, labels };

let element: HTMLElement;
let map: L.Map | null = null;
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  element = document.createElement('div');
  document.body.append(element);
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  map?.remove();
  map = null;
  element.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  window.localStorage.clear();
});

function open(satellite: SatelliteSetup | null = setup) {
  map = createMap(element, [36.7, -4.4], 12, null, satellite);
  return map;
}

const buttons = () => ({
  map: element.querySelector<HTMLButtonElement>('button:nth-of-type(1)') as HTMLButtonElement,
  satellite: element.querySelector<HTMLButtonElement>('button:nth-of-type(2)') as HTMLButtonElement,
});
const attribution = () => element.querySelector('.leaflet-control-attribution')?.textContent ?? '';
const notice = () => element.querySelector('[role="status"]') as HTMLElement;

/** The satellite tile layer, found by its address. */
function satelliteLayer(): L.TileLayer {
  let found: L.TileLayer | null = null;
  map?.eachLayer((layer) => {
    if (
      layer instanceof L.TileLayer &&
      layer.getTileUrl({ x: 1, y: 2, z: 3 } as L.Coords).includes('/satellite/')
    )
      found = layer;
  });
  return found as unknown as L.TileLayer;
}
const hasLayer = (needle: string) => {
  let found = false;
  map?.eachLayer((layer) => {
    if (
      layer instanceof L.TileLayer &&
      layer.getTileUrl({ x: 1, y: 2, z: 3 } as L.Coords).includes(needle)
    )
      found = true;
  });
  return found;
};

/** Lets a tile fail the way the browser reports it: no status, only an error. */
async function failATile(src = '/es/cruising/api/satellite/3/1/2?t=x') {
  // Satellite is not on screen until the choice is applied (it may await a refresh).
  await vi.waitFor(() => expect(hasLayer('/satellite/')).toBe(true));
  satelliteLayer().fire('tileerror', {
    tile: { src } as HTMLImageElement,
    coords: { x: 1, y: 2, z: 3 },
  });
}

describe('the toggle', () => {
  it('is two real buttons in a labelled group, Map pressed to begin with', () => {
    open();
    const group = element.querySelector('[role="group"]') as HTMLElement;
    expect(group.getAttribute('aria-label')).toBe('Map layer');
    const { map: mapButton, satellite } = buttons();
    expect(mapButton.tagName).toBe('BUTTON');
    expect(satellite.tagName).toBe('BUTTON');
    expect(mapButton.type).toBe('button');
    expect(mapButton.textContent).toBe('Map');
    expect(satellite.textContent).toBe('Satellite');
    expect(mapButton.getAttribute('aria-pressed')).toBe('true');
    expect(satellite.getAttribute('aria-pressed')).toBe('false');
    // Reached with Tab: no tabindex takes the buttons out of the order.
    expect(mapButton.getAttribute('tabindex')).toBeNull();
    expect(satellite.getAttribute('tabindex')).toBeNull();
    expect(hasLayer('tile.openstreetmap.org')).toBe(true);
    expect(hasLayer('/satellite/')).toBe(false);
  });

  it('switches layers on a click, moves aria-pressed and remembers the choice', async () => {
    open();
    buttons().satellite.click();
    await vi.waitFor(() => expect(buttons().satellite.getAttribute('aria-pressed')).toBe('true'));
    expect(buttons().map.getAttribute('aria-pressed')).toBe('false');
    expect(hasLayer('/satellite/')).toBe(true);
    expect(hasLayer('tile.openstreetmap.org')).toBe(false);
    expect(window.localStorage.getItem(MAP_LAYER_STORAGE_KEY)).toBe('satellite');
    buttons().map.click();
    expect(buttons().map.getAttribute('aria-pressed')).toBe('true');
    expect(hasLayer('tile.openstreetmap.org')).toBe(true);
    expect(hasLayer('/satellite/')).toBe(false);
    expect(window.localStorage.getItem(MAP_LAYER_STORAGE_KEY)).toBe('map');
  });

  it("asks the same-origin route with the page's token, never another host", async () => {
    open();
    buttons().satellite.click();
    await vi.waitFor(() => expect(hasLayer('/satellite/')).toBe(true));
    const url = satelliteLayer().getTileUrl({ x: 5, y: 6, z: 7 } as L.Coords);
    // Leaflet takes the zoom from the map (12), the column and row from the tile.
    expect(url).toBe('/es/cruising/api/satellite/12/5/6?t=first.token-0123456789');
  });

  it('is not drawn at all without a token (no key, paused or the API out of reach)', () => {
    open(null);
    expect(element.querySelector('[role="group"]')).toBeNull();
    expect(
      element.querySelector('button.leaflet-control-zoom-in, a.leaflet-control-zoom-in'),
    ).not.toBeNull();
    expect(element.querySelectorAll('[role="group"] button')).toHaveLength(0);
    expect(attribution()).toContain('OpenStreetMap');
  });
});

describe('the attribution', () => {
  it("is OpenStreetMap's on Map and Esri's on Satellite, never both", async () => {
    open();
    expect(attribution()).toContain('OpenStreetMap');
    expect(attribution()).not.toContain('Esri');
    buttons().satellite.click();
    await vi.waitFor(() => expect(attribution()).toContain(SATELLITE_ATTRIBUTION));
    expect(attribution()).not.toContain('OpenStreetMap');
    expect(SATELLITE_ATTRIBUTION).toBe(
      'Powered by Esri | Esri, Vantor, Earthstar Geographics, and the GIS User Community',
    );
    buttons().map.click();
    expect(attribution()).toContain('OpenStreetMap');
    expect(attribution()).not.toContain('Esri');
    expect(TILE_ATTRIBUTION).toContain('OpenStreetMap');
  });
});

describe('the remembered choice', () => {
  it('opens on Satellite when it was the last choice', async () => {
    window.localStorage.setItem(MAP_LAYER_STORAGE_KEY, 'satellite');
    open();
    await vi.waitFor(() => expect(buttons().satellite.getAttribute('aria-pressed')).toBe('true'));
    expect(hasLayer('/satellite/')).toBe(true);
    expect(attribution()).toContain('Esri');
  });

  it('opens on Map when the stored choice is Satellite but the page has no token', () => {
    window.localStorage.setItem(MAP_LAYER_STORAGE_KEY, 'satellite');
    open(null);
    expect(hasLayer('tile.openstreetmap.org')).toBe(true);
    expect(attribution()).toContain('OpenStreetMap');
  });

  it('works with the storage blocked: Map to begin with, and the toggle still switches', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new DOMException('blocked', 'SecurityError');
      },
      setItem: () => {
        throw new DOMException('blocked', 'SecurityError');
      },
    });
    open();
    expect(buttons().map.getAttribute('aria-pressed')).toBe('true');
    buttons().satellite.click();
    await vi.waitFor(() => expect(buttons().satellite.getAttribute('aria-pressed')).toBe('true'));
    buttons().map.click();
    expect(buttons().map.getAttribute('aria-pressed')).toBe('true');
  });
});

describe('when satellite is paused', () => {
  it('goes back to Map by itself, says so in a polite live region and forgets nothing', async () => {
    open();
    expect(notice().getAttribute('aria-live')).toBe('polite');
    expect(notice().textContent).toBe('');
    buttons().satellite.click();
    await vi.waitFor(() => expect(hasLayer('/satellite/')).toBe(true));
    fetchMock.mockResolvedValue(
      new Response(null, { status: 429, headers: { 'X-Satellite': 'paused' } }),
    );
    await failATile();
    await vi.waitFor(() => expect(buttons().map.getAttribute('aria-pressed')).toBe('true'));
    expect(notice().textContent).toBe('Satellite is paused for today. Showing the map.');
    expect(hasLayer('tile.openstreetmap.org')).toBe(true);
    expect(hasLayer('/satellite/')).toBe(false);
    expect(attribution()).toContain('OpenStreetMap');
    // It asked the tile's own address, same-origin.
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/es/cruising/api/satellite/3/1/2?t=x');
    // The pause is not the visitor's choice: what the device remembers is untouched.
    expect(window.localStorage.getItem(MAP_LAYER_STORAGE_KEY)).toBe('satellite');
  });

  it('keeps Satellite for a plain tile error (a 429 without the header, a network failure)', async () => {
    open();
    buttons().satellite.click();
    await vi.waitFor(() => expect(hasLayer('/satellite/')).toBe(true));
    fetchMock.mockResolvedValue(new Response(null, { status: 429 }));
    await failATile();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(buttons().satellite.getAttribute('aria-pressed')).toBe('true');
    expect(notice().textContent).toBe('');
  });

  it('falls back when the token refresh says satellite is off', async () => {
    open();
    window.localStorage.setItem(MAP_LAYER_STORAGE_KEY, 'satellite');
    buttons().satellite.click();
    await vi.waitFor(() => expect(hasLayer('/satellite/')).toBe(true));
    // A tile of an expired token is a 404: the map asks for another token, which says off.
    fetchMock.mockImplementation(async (input) =>
      String(input).includes('map-token')
        ? Response.json({ token: 'x', expiresAt: '2026-12-04T00:00:00Z', satellite: false })
        : new Response(null, { status: 404 }),
    );
    await failATile();
    await vi.waitFor(() => expect(buttons().map.getAttribute('aria-pressed')).toBe('true'));
    expect(notice().textContent).toBe('Satellite is paused for today. Showing the map.');
  });
});

describe('a refresh that says satellite is off', () => {
  it('has a null token and expiry, and still pauses: it is not a failed refresh', async () => {
    open();
    buttons().satellite.click();
    await vi.waitFor(() => expect(hasLayer('/satellite/')).toBe(true));
    fetchMock.mockImplementation(async (input) =>
      String(input).includes('map-token')
        ? Response.json({ token: null, expiresAt: null, satellite: false })
        : new Response(null, { status: 404 }),
    );
    await failATile();
    await vi.waitFor(() => expect(buttons().map.getAttribute('aria-pressed')).toBe('true'));
    expect(notice().textContent).toBe('Satellite is paused for today. Showing the map.');
    expect(hasLayer('/satellite/')).toBe(false);
  });
});

describe("a city map's token", () => {
  it('limits the satellite layer to the token box plus 0.5 degrees, so no tile outside is asked for', async () => {
    open({ config: { ...config, bbox: '-4.5,36.6,-4.3,36.8' }, labels });
    buttons().satellite.click();
    await vi.waitFor(() => expect(hasLayer('/satellite/')).toBe(true));
    const bounds = (satelliteLayer().options as { bounds?: L.LatLngBounds }).bounds;
    expect(bounds?.getSouthWest()).toMatchObject({ lat: 36.1, lng: -5 });
    expect(bounds?.getNorthEast()).toMatchObject({ lat: 37.3, lng: -3.8 });
  });

  it('leaves the free map unbounded', async () => {
    open();
    buttons().satellite.click();
    await vi.waitFor(() => expect(hasLayer('/satellite/')).toBe(true));
    expect((satelliteLayer().options as { bounds?: unknown }).bounds ?? null).toBeNull();
  });
});

describe('a tile the API refuses with 404', () => {
  const tokenCalls = () =>
    fetchMock.mock.calls.filter(([url]) => String(url).includes('map-token'));

  function answer(token: Response | (() => Response)) {
    fetchMock.mockImplementation(async (input) =>
      String(input).includes('map-token')
        ? typeof token === 'function'
          ? token()
          : token
        : new Response(null, { status: 404 }),
    );
  }

  it('gets ONE new token, and a second refusal falls back to Map instead of asking again', async () => {
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    open();
    buttons().satellite.click();
    await vi.waitFor(() => expect(hasLayer('/satellite/')).toBe(true));
    answer(() =>
      Response.json({ token: 'again.token-0123456789', expiresAt: 'x', satellite: true }),
    );
    await failATile();
    await vi.waitFor(() => expect(tokenCalls()).toHaveLength(1));
    expect(buttons().satellite.getAttribute('aria-pressed')).toBe('true');
    // Well after the probe's pause, the new token's tile is refused too.
    now += 60_000;
    await failATile();
    await vi.waitFor(() => expect(buttons().map.getAttribute('aria-pressed')).toBe('true'));
    expect(tokenCalls()).toHaveLength(1);
    expect(notice().textContent).toBe("Satellite isn't available right now. Showing the map.");
    expect(hasLayer('/satellite/')).toBe(false);
    vi.restoreAllMocks();
  });

  it('falls back to Map, saying it is unavailable (not paused), when the refresh fails', async () => {
    open();
    buttons().satellite.click();
    await vi.waitFor(() => expect(hasLayer('/satellite/')).toBe(true));
    answer(() => new Response(null, { status: 502 }));
    await failATile();
    await vi.waitFor(() => expect(buttons().map.getAttribute('aria-pressed')).toBe('true'));
    expect(notice().textContent).toBe("Satellite isn't available right now. Showing the map.");
    expect(hasLayer('tile.openstreetmap.org')).toBe(true);
  });
});

describe('a plain 429 (a quota)', () => {
  it('tries that tile once more after Retry-After, and no more', async () => {
    open();
    buttons().satellite.click();
    await vi.waitFor(() => expect(hasLayer('/satellite/')).toBe(true));
    fetchMock.mockResolvedValue(
      new Response(null, { status: 429, headers: { 'Retry-After': '3' } }),
    );
    const writes: string[] = [];
    const tile = {
      get src() {
        return '/es/cruising/api/satellite/3/1/2?t=x';
      },
      set src(value: string) {
        writes.push(value);
      },
    };
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const fail = () =>
      satelliteLayer().fire('tileerror', { tile: tile as unknown as HTMLImageElement });
    fail();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(2900);
    expect(writes).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    // With the token the layer has by then.
    expect(writes).toEqual(['/es/cruising/api/satellite/3/1/2?t=first.token-0123456789']);
    // It fails again: not tried a second time.
    now += 60_000;
    fail();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(writes).toHaveLength(1);
    expect(buttons().satellite.getAttribute('aria-pressed')).toBe('true');
    vi.restoreAllMocks();
  });
});

/** A tile as Leaflet hands it over: an address that records what it is set to. */
function fakeTile(src: string) {
  const writes: string[] = [];
  return {
    writes,
    tile: {
      get src() {
        return src;
      },
      set src(value: string) {
        writes.push(value);
      },
    } as unknown as HTMLImageElement,
  };
}

describe('choosing Satellite again after a fallback', () => {
  it('always asks for a fresh token, even though the old one had its rescue', async () => {
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    open();
    buttons().satellite.click();
    await vi.waitFor(() => expect(hasLayer('/satellite/')).toBe(true));
    let issued = 0;
    fetchMock.mockImplementation(async (input) =>
      String(input).includes('map-token')
        ? Response.json({
            token: `fresh.token-${String((issued += 1)).padStart(10, '0')}`,
            expiresAt: 'x',
            satellite: true,
          })
        : new Response(null, { status: 404 }),
    );
    // The token's one rescue, then a second refusal: back to Map.
    await failATile();
    await vi.waitFor(() => expect(issued).toBe(1));
    now += 60_000;
    await failATile();
    await vi.waitFor(() => expect(buttons().map.getAttribute('aria-pressed')).toBe('true'));
    expect(notice().textContent).toBe("Satellite isn't available right now. Showing the map.");
    // The visitor asks again: a new token is asked for at once, and Satellite is shown with it.
    buttons().satellite.click();
    await vi.waitFor(() => expect(buttons().satellite.getAttribute('aria-pressed')).toBe('true'));
    expect(issued).toBe(2);
    expect(satelliteLayer().getTileUrl({ x: 1, y: 2, z: 3 } as L.Coords)).toContain(
      't=fresh.token-0000000002',
    );
    expect(notice().textContent).toBe('');
    // ... and that token has its own rescue left.
    now += 60_000;
    await failATile();
    await vi.waitFor(() => expect(issued).toBe(3));
    expect(buttons().satellite.getAttribute('aria-pressed')).toBe('true');
    vi.restoreAllMocks();
  });

  it('stays on Map, saying so, when no fresh token can be had', async () => {
    open();
    buttons().satellite.click();
    await vi.waitFor(() => expect(hasLayer('/satellite/')).toBe(true));
    fetchMock.mockImplementation(async (input) =>
      String(input).includes('map-token')
        ? new Response(null, { status: 502 })
        : new Response(null, { status: 404 }),
    );
    await failATile();
    await vi.waitFor(() => expect(buttons().map.getAttribute('aria-pressed')).toBe('true'));
    buttons().satellite.click();
    await vi.waitFor(() => expect(notice().textContent).toContain('right now'));
    expect(buttons().map.getAttribute('aria-pressed')).toBe('true');
    expect(hasLayer('/satellite/')).toBe(false);
  });
});

describe('after a refresh', () => {
  it('reloads only the tiles that failed, each with the new token, and none that loaded', async () => {
    open();
    buttons().satellite.click();
    await vi.waitFor(() => expect(hasLayer('/satellite/')).toBe(true));
    const redraw = vi.spyOn(satelliteLayer(), 'redraw');
    fetchMock.mockImplementation(async (input) =>
      String(input).includes('map-token')
        ? Response.json({ token: 'new.token-0123456789', expiresAt: 'x', satellite: true })
        : new Response(null, { status: 404 }),
    );
    const a = fakeTile('/es/cruising/api/satellite/3/1/2?t=first.token-0123456789');
    const b = fakeTile('/es/cruising/api/satellite/3/2/2?t=first.token-0123456789');
    const loaded = fakeTile('/es/cruising/api/satellite/3/3/2?t=first.token-0123456789');
    const layer = satelliteLayer();
    layer.fire('tileerror', { tile: loaded.tile });
    layer.fire('tileload', { tile: loaded.tile });
    layer.fire('tileerror', { tile: b.tile });
    layer.fire('tileerror', { tile: a.tile });
    await vi.waitFor(() => expect(a.writes).toHaveLength(1));
    expect(a.writes).toEqual(['/es/cruising/api/satellite/3/1/2?t=new.token-0123456789']);
    expect(b.writes).toEqual(['/es/cruising/api/satellite/3/2/2?t=new.token-0123456789']);
    expect(loaded.writes).toEqual([]);
    expect(redraw).not.toHaveBeenCalled();
  });
});

describe('the retries after a plain 429', () => {
  async function onSatellite() {
    open();
    buttons().satellite.click();
    await vi.waitFor(() => expect(hasLayer('/satellite/')).toBe(true));
    fetchMock.mockResolvedValue(
      new Response(null, { status: 429, headers: { 'Retry-After': '3' } }),
    );
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  }
  const src = (n: number) => `/es/cruising/api/satellite/3/${n}/2?t=first.token-0123456789`;

  it('gives every tile that failed its own single retry, not only the one that was checked', async () => {
    await onSatellite();
    const tiles = [1, 2, 3].map((n) => fakeTile(src(n)));
    const layer = satelliteLayer();
    // The first is checked; the others fail while its answer is on the way and right after it.
    layer.fire('tileerror', { tile: tiles[0]?.tile });
    layer.fire('tileerror', { tile: tiles[1]?.tile });
    await vi.advanceTimersByTimeAsync(0);
    layer.fire('tileerror', { tile: tiles[2]?.tile });
    await vi.advanceTimersByTimeAsync(3100);
    for (const { writes } of tiles) expect(writes).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60_000);
    for (const { writes } of tiles) expect(writes).toHaveLength(1);
  });

  it('cancels them when the layer is switched to Map', async () => {
    await onSatellite();
    const tiles = [1, 2].map((n) => fakeTile(src(n)));
    for (const { tile } of tiles) satelliteLayer().fire('tileerror', { tile });
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    buttons().map.click();
    // No timer is left behind: the retries are cleared, not just made harmless.
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
    for (const { writes } of tiles) expect(writes).toEqual([]);
  });

  it('cancels them when the map is removed', async () => {
    await onSatellite();
    const tiles = [1, 2].map((n) => fakeTile(src(n)));
    for (const { tile } of tiles) satelliteLayer().fire('tileerror', { tile });
    await vi.advanceTimersByTimeAsync(0);
    const timers = vi.getTimerCount();
    map?.remove();
    map = null;
    expect(vi.getTimerCount()).toBeLessThan(timers);
    await vi.advanceTimersByTimeAsync(10_000);
    for (const { writes } of tiles) expect(writes).toEqual([]);
  });
});

describe('the token', () => {
  it('is asked for again, through the same-origin route, before it runs out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    fetchMock.mockResolvedValue(
      Response.json({
        token: 'second.token-9876543210',
        expiresAt: '2026-12-04T01:00:00Z',
        satellite: true,
      }),
    );
    open({ config: { ...config, bbox: '-4.5,36.6,-4.3,36.8' }, labels });
    buttons().satellite.click();
    await vi.advanceTimersByTimeAsync(25 * 60 * 1000 + 100);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/es/cruising/api/map-token');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ bbox: '-4.5,36.6,-4.3,36.8' });
    expect(satelliteLayer().getTileUrl({ x: 1, y: 2, z: 3 } as L.Coords)).toContain(
      't=second.token-9876543210',
    );
  });

  it('is not asked for while the map shows Map', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    open();
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
