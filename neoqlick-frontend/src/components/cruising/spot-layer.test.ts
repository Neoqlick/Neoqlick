// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { CruisingSpotSummary } from '@/lib/api/cruising';
import { L } from './leaflet-shared';
import { createSpotLayer, type SpotLayerText } from './spot-layer';

const text: SpotLayerText = {
  view: 'See it',
  reviews: (count) => `${count} reviews`,
  noReviews: 'No ratings',
  hereNow: (count) => `${count} here now`,
  alerts: (count) => `${count} alerts`,
  group: (count) => `${count} spots, zoom in`,
  groupDetails: (count, details) => `${count} spots (${details}), zoom in`,
  stack: (count) => `${count} spots at this point`,
  stackDetails: (count, details) => `${count} spots at this point (${details})`,
  stackTitle: (count) => `${count} spots here`,
  typeName: (type) => type,
  osmCredit: 'Venue data © {osm} contributors · {odbl}',
};

const spot = (id: string, lat: number, lng: number): CruisingSpotSummary => ({
  id,
  slug: id,
  name: `Spot ${id}`,
  type: 'PARK',
  lat,
  lng,
  ratingAvg: 0,
  ratingCount: 0,
});

const open: { map: L.Map; element: HTMLElement }[] = [];

function mapAt(lat: number, lng: number, zoom: number) {
  const element = document.createElement('div');
  Object.defineProperty(element, 'clientWidth', { value: 900 });
  Object.defineProperty(element, 'clientHeight', { value: 600 });
  document.body.append(element);
  const map = L.map(element, {
    center: [lat, lng],
    zoom,
    zoomAnimation: false,
    fadeAnimation: false,
    markerZoomAnimation: false,
  });
  const layer = createSpotLayer(map, { spotBase: '/spots/', text: () => text });
  open.push({ map, element });
  return { map, layer, element };
}

const buttons = (element: HTMLElement) => [
  ...element.querySelectorAll<HTMLButtonElement>('.leaflet-marker-icon button'),
];

afterEach(() => {
  for (const { map, element } of open.splice(0)) {
    map.remove();
    element.remove();
  }
});

describe('a group of places', () => {
  const near = [spot('a', 40.4, -3.7), spot('b', 40.4005, -3.7005)];

  it('shows people and alerts on its icon and in its name', () => {
    const { layer, element } = mapAt(40.4, -3.7, 9);
    layer.update({ spots: near, active: new Map([['b', 3]]), alerts: new Map([['a', 2]]) });
    const [group, ...rest] = buttons(element);
    expect(rest).toHaveLength(0);
    expect(group?.getAttribute('aria-label')).toBe('2 spots (3 here now, 2 alerts), zoom in');
    // The count of the group, the ring's count and the alert badge.
    expect(group?.textContent).toContain('2');
    expect(group?.querySelector('span')).not.toBeNull();
    expect(group?.textContent).toContain('!2');
    expect(group?.textContent).toContain('3');
  });

  it('says nothing extra when nothing is carried', () => {
    const { layer, element } = mapAt(40.4, -3.7, 9);
    layer.update({ spots: near });
    expect(buttons(element)[0]?.getAttribute('aria-label')).toBe('2 spots, zoom in');
    expect(buttons(element)[0]?.querySelector('span')).toBeNull();
  });

  it('is drawn again when the 60 s poll brings a new count, and not when nothing changed', () => {
    const { layer, element } = mapAt(40.4, -3.7, 9);
    layer.update({ spots: near, alerts: new Map([['a', 1]]) });
    const first = buttons(element)[0];
    expect(first?.getAttribute('aria-label')).toBe('2 spots (1 alerts), zoom in');
    layer.update({ spots: near, alerts: new Map([['a', 1]]) });
    expect(buttons(element)[0]).toBe(first);
    layer.update({ spots: near, alerts: new Map([['a', 1]]), active: new Map([['b', 2]]) });
    expect(buttons(element)[0]).not.toBe(first);
    expect(buttons(element)[0]?.getAttribute('aria-label')).toBe(
      '2 spots (2 here now, 1 alerts), zoom in',
    );
  });

  it('lists what each place carries when they share a point', () => {
    const same = [spot('a', 40.4, -3.7), spot('b', 40.4, -3.7)];
    const { layer, element } = mapAt(40.4, -3.7, 12);
    layer.update({ spots: same, alerts: new Map([['b', 1]]) });
    const group = buttons(element)[0];
    expect(group?.getAttribute('aria-label')).toBe('2 spots at this point (1 alerts)');
    group?.click();
    const items = [...element.querySelectorAll('.leaflet-popup li')].map((li) => li.textContent);
    expect(items).toHaveLength(2);
    expect(items[0]).not.toContain('alerts');
    expect(items[1]).toContain('1 alerts');
  });
});

describe('the copy of the world nearest the view', () => {
  it('shows a place at 179.9° to a view centred on −178°, once', () => {
    const { layer, element, map } = mapAt(-17, -178, 6);
    layer.update({ spots: [spot('a', -17, 179.9)] });
    expect(buttons(element)).toHaveLength(1);
    const icon = element.querySelector('.leaflet-marker-icon');
    expect(icon).not.toBeNull();
    // Placed at −180.1°, beside the view, not 360° away.
    const point = map.latLngToContainerPoint([-17, -180.1]);
    expect(Math.abs(point.x)).toBeLessThan(900);
  });

  it('and a place at −179.9° to a view centred on 178°', () => {
    const { layer, element } = mapAt(-17, 178, 6);
    layer.update({ spots: [spot('a', -17, -179.9)] });
    expect(buttons(element)).toHaveLength(1);
  });

  it('leaves out what is far from the view', () => {
    const { layer, element } = mapAt(40.4, -3.7, 9);
    layer.update({ spots: [spot('a', -17, 179.9)] });
    expect(buttons(element)).toHaveLength(0);
  });
});

describe('the edges of the map', () => {
  it('draws a group in the corner where the zoom buttons are, with its alert', () => {
    const { layer, element, map } = mapAt(40.4, -3.7, 9);
    const corner = map.containerPointToLatLng([30, 30]);
    const near = [spot('a', corner.lat, corner.lng), spot('b', corner.lat + 0.0005, corner.lng)];
    layer.update({ spots: near, alerts: new Map([['a', 1]]) });
    expect(buttons(element)).toHaveLength(1);
    expect(buttons(element)[0]?.getAttribute('aria-label')).toContain('1 alerts');
  });

  it('pans a marker into view for the keyboard, not for a click', () => {
    const { layer, element, map } = mapAt(40.4, -3.7, 9);
    layer.update({ spots: [spot('a', 40.4, -3.7), spot('b', 41.3, -3.7)] });
    const pans: unknown[] = [];
    map.panInside = ((...args: unknown[]) => {
      pans.push(args);
      return map;
    }) as typeof map.panInside;
    const [first, second] = buttons(element);
    // A mouse press: the focus it gives must not move the map from under the pointer.
    document.dispatchEvent(new Event('pointerdown'));
    first?.focus();
    expect(pans).toHaveLength(0);
    // A key press: Tab to the next marker.
    document.dispatchEvent(new Event('keydown'));
    second?.focus();
    expect(pans).toHaveLength(1);
  });
});

describe('the credit of OpenStreetMap data', () => {
  const imported = { ...spot('osm', 40.4, -3.7), osm: true };
  const member = { ...spot('member', 41.4, -3.7), osm: false };
  const attribution = (element: HTMLElement) =>
    element.querySelector('.leaflet-control-attribution')?.textContent ?? '';

  it('is in the attribution while a place with OpenStreetMap data is on the map, and only then', () => {
    const { layer, element } = mapAt(40.4, -3.7, 9);
    layer.update({ spots: [member] });
    expect(attribution(element)).not.toContain('Venue data');
    layer.update({ spots: [member, imported] });
    expect(attribution(element)).toContain('Venue data © OpenStreetMap contributors · ODbL');
    const links = [...element.querySelectorAll('.leaflet-control-attribution a')].map((a) =>
      a.getAttribute('href'),
    );
    expect(links).toContain('https://www.openstreetmap.org/copyright');
    expect(links).toContain('https://opendatacommons.org/licenses/odbl/1-0/');
    layer.update({ spots: [member] });
    expect(attribution(element)).not.toContain('Venue data');
  });

  it('stays when another attribution is added and removed (the layer swap)', () => {
    const { map, layer, element } = mapAt(40.4, -3.7, 9);
    layer.update({ spots: [imported] });
    map.attributionControl.addAttribution('Powered by Esri');
    map.attributionControl.removeAttribution('Powered by Esri');
    expect(attribution(element)).toContain('Venue data');
  });

  it('is in the popup of an imported place and not in a member’s', () => {
    const { layer, element } = mapAt(40.4, -3.7, 12);
    layer.update({ spots: [imported] });
    buttons(element)[0]?.click();
    expect(element.querySelector('.leaflet-popup')?.textContent).toContain('Venue data ©');
    layer.update({ spots: [{ ...member, lat: 40.4, lng: -3.7 }] });
    buttons(element)[0]?.click();
    expect(element.querySelector('.leaflet-popup')?.textContent).not.toContain('Venue data');
  });

  it('is in the list of places at one point when one of them has it', () => {
    const { layer, element } = mapAt(40.4, -3.7, 12);
    layer.update({ spots: [imported, { ...member, lat: 40.4, lng: -3.7 }] });
    buttons(element)[0]?.click();
    expect(element.querySelector('.leaflet-popup')?.textContent).toContain('Venue data ©');
  });
});
