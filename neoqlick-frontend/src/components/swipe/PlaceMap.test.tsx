// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { placeGrid } from '@/lib/swipe-places';
import { PlaceMap, type PlaceMapLabels } from './PlaceMap';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LABELS: PlaceMapLabels = {
  map: 'Map of Cafe',
  noMap: 'No map',
  tileError: 'Some tiles did not load',
  layerGroup: 'Layer',
  layerMap: 'Map',
  layerSatellite: 'Satellite',
  satellitePaused: 'Satellite is paused',
};
const grid = placeGrid(40.417, -3.704);

let container: HTMLDivElement;
let root: Root;
const upstream = vi.fn<typeof fetch>();

const show = (props: { mapToken?: string | null; satellite?: boolean } = {}) =>
  act(async () =>
    root.render(
      <PlaceMap
        grid={grid}
        base="/en/swipe"
        mapToken={props.mapToken === undefined ? 'tok-0123456789abcdef' : props.mapToken}
        satellite={props.satellite ?? true}
        labels={LABELS}
        attribution={<a href="https://www.openstreetmap.org/copyright">OSM</a>}
      />,
    ),
  );
const tiles = () => [...container.querySelectorAll<HTMLImageElement>('img')];
const layerButton = (name: string) =>
  [...container.querySelectorAll('button')].find((b) => b.textContent === name)!;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  window.localStorage.clear();
  upstream.mockReset();
  vi.stubGlobal('fetch', upstream);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('the map of a place', () => {
  it('draws the nine tiles of the place through the website’s route, with no referrer and no alt text', async () => {
    await show();
    expect(tiles()).toHaveLength(9);
    const middle = grid.tiles[4]!;
    expect(tiles()[4]!.getAttribute('src')).toBe(
      `/en/swipe/place-tile/osm/15/${middle.x}/${middle.y}?t=tok-0123456789abcdef`,
    );
    for (const tile of tiles()) {
      expect(tile.getAttribute('alt')).toBe('');
      expect(tile.getAttribute('referrerpolicy')).toBe('no-referrer');
      expect(tile.getAttribute('src')).not.toMatch(/api\./);
    }
    expect(container.querySelector('figure')!.getAttribute('aria-label')).toBe('Map of Cafe');
  });

  it('says there is no map when the API sent no token, and draws no tile', async () => {
    await show({ mapToken: null });
    expect(tiles()).toHaveLength(0);
    expect(container.textContent).toContain('No map');
    expect(container.querySelector('a[href*="openstreetmap.org/copyright"]')).not.toBeNull();
  });

  it('has no toggle when the satellite is off, and credits OpenStreetMap', async () => {
    await show({ satellite: false });
    expect(container.querySelector('fieldset')).toBeNull();
    expect(container.querySelector('a[href*="openstreetmap.org/copyright"]')).not.toBeNull();
  });

  it('switches to the satellite, remembers it and adds Esri’s credit beside OpenStreetMap’s', async () => {
    await show();
    expect(layerButton('Map').getAttribute('aria-pressed')).toBe('true');
    await act(async () => layerButton('Satellite').click());
    expect(tiles()[0]!.getAttribute('src')).toContain('/place-tile/sat/15/');
    expect(window.localStorage.getItem('nq-map-layer')).toBe('satellite');
    expect(container.textContent).toContain('Powered by Esri');
    // OpenStreetMap's credit stays: the place's name is its data; Esri's is beside it.
    expect(container.querySelector('a[href*="openstreetmap.org"]')).not.toBeNull();
  });

  it('goes back to the map for this visit when the satellite is paused, and says so', async () => {
    window.localStorage.setItem('nq-map-layer', 'satellite');
    await show();
    upstream.mockResolvedValue(
      new Response(null, { status: 429, headers: { 'X-Satellite': 'paused' } }),
    );
    await act(async () => {
      tiles()[0]!.dispatchEvent(new Event('error'));
    });
    await act(async () => {});
    expect(container.textContent).toContain('Satellite is paused');
    expect(tiles()[0]!.getAttribute('src')).toContain('/place-tile/osm/15/');
    // The person's choice is not overwritten by a pause.
    expect(window.localStorage.getItem('nq-map-layer')).toBe('satellite');
  });

  it('shows a grey square and one notice for a tile that fails, asking once more at most', async () => {
    await show({ satellite: false });
    upstream.mockResolvedValue(new Response(null, { status: 502 }));
    await act(async () => {
      tiles()[0]!.dispatchEvent(new Event('error'));
    });
    await act(async () => {});
    expect(container.querySelectorAll('[data-failed="true"]').length).toBe(1);
    expect(container.textContent).toContain('Some tiles did not load');
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it('clears the notice of tiles that did not load when the layer changes', async () => {
    await show();
    upstream.mockResolvedValue(new Response(null, { status: 502 }));
    await act(async () => {
      tiles()[0]!.dispatchEvent(new Event('error'));
    });
    await act(async () => {});
    expect(container.textContent).toContain('Some tiles did not load');
    await act(async () => layerButton('Satellite').click());
    expect(container.textContent).not.toContain('Some tiles did not load');
  });

  it('puts the marker where the place is inside the nine tiles', async () => {
    await show();
    const marker = container.querySelector<HTMLElement>('[aria-hidden="true"]')!;
    expect(parseFloat(marker.style.left)).toBeCloseTo(grid.marker.x * 100, 3);
    expect(parseFloat(marker.style.top)).toBeCloseTo(grid.marker.y * 100, 3);
  });
});
