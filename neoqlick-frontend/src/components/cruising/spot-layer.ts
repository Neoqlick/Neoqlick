import type { CruisingSpotSummary } from '@/lib/api/cruising';
import { formatRating, type CruisingSpotType } from '@/lib/cruising';
import {
  clusterSpots,
  MAP_MAX_ZOOM,
  type ClusterGroup,
  type ClusterItem,
} from '@/lib/cruising-map';
import styles from './Cruising.module.css';
import community from './CruisingCommunity.module.css';
import { L, prefersReducedMotion, TYPE_GLYPH } from './leaflet-shared';

/**
 * The markers of the spots on a Leaflet map, shared by the big map and a city's map: grouped by
 * `clusterSpots` whenever the view settles (not on every frame), each one a real button with its
 * own name, a group opening by zooming in and a stack of places at one spot opening a list.
 */

export type SpotLayerText = {
  view: string;
  reviews: (count: number) => string;
  noReviews: string;
  hereNow: (count: number) => string;
  alerts: (count: number) => string;
  /** "12 places, zoom in" */
  group: (count: number) => string;
  /** "3 places at this spot, show the list" */
  stack: (count: number) => string;
  /** The heading of that list. */
  stackTitle: (count: number) => string;
  typeName: (type: CruisingSpotType) => string;
};

export type SpotLayerData = {
  spots: readonly CruisingSpotSummary[];
  /** Spot id → people there now (entered members only). */
  active?: ReadonlyMap<string, number>;
  /** Spot id → active safety alerts (entered members only). */
  alerts?: ReadonlyMap<string, number>;
  /** Only the spots with someone there now. */
  activeOnly?: boolean;
};

export type SpotLayer = {
  update: (data: SpotLayerData) => void;
  destroy: () => void;
};

/** How much of the view, on each side, still gets markers. */
const VIEW_PAD = 0.25;
const SINGLE_SIZE = 26;
const GROUP_SIZE = 44;
const BIG_GROUP_SIZE = 52;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function countText(count: number, max: number): string {
  return count > max ? `${max}+` : String(Math.max(0, Math.floor(count)));
}

export function createSpotLayer(
  map: L.Map,
  options: { spotBase: string; text: () => SpotLayerText },
): SpotLayer {
  const layer = L.layerGroup().addTo(map);
  let data: SpotLayerData = { spots: [] };
  /** Where to put the keyboard focus after the next draw (a keyboard user opened a group). */
  let refocus: { lat: number; lng: number } | null = null;
  /** The marker's button a keyboard user opened a popup from. */
  let opener: HTMLElement | null = null;
  /** The markers on the map now, with their boxes. */
  const shown = new Map<string, { item: ClusterItem<CruisingSpotSummary>; marker: L.Marker }>();

  const here = (id: string) => data.active?.get(id) ?? 0;
  const warned = (id: string) => data.alerts?.get(id) ?? 0;

  function spotPopup(spot: CruisingSpotSummary): HTMLElement {
    const text = options.text();
    const box = el('div', styles.popup);
    box.append(el('strong', undefined, spot.name));
    box.append(
      el(
        'p',
        undefined,
        `${text.typeName(spot.type)} · ${
          spot.ratingCount > 0
            ? `${formatRating(spot.ratingAvg)} (${text.reviews(spot.ratingCount)})`
            : text.noReviews
        }`,
      ),
    );
    if (here(spot.id) > 0) box.append(el('p', styles.popupActive, text.hereNow(here(spot.id))));
    if (warned(spot.id) > 0) {
      box.append(el('p', community.popupAlert, `⚠ ${text.alerts(warned(spot.id))}`));
    }
    const link = el('a', styles.popupLink, text.view);
    link.href = `${options.spotBase}${spot.slug}`;
    box.append(link);
    return box;
  }

  function singleIcon(spot: CruisingSpotSummary): L.DivIcon {
    const text = options.text();
    const people = here(spot.id);
    const warnings = warned(spot.id);
    const button = el(
      'button',
      [
        styles.marker,
        styles[`marker${spot.type}`],
        people > 0 ? styles.markerActive : '',
        warnings > 0 ? community.markerAlert : '',
      ]
        .filter(Boolean)
        .join(' '),
      TYPE_GLYPH[spot.type],
    );
    button.type = 'button';
    button.setAttribute(
      'aria-label',
      `${spot.name} (${text.typeName(spot.type)}${people > 0 ? `, ${text.hereNow(people)}` : ''}${
        warnings > 0 ? `, ${text.alerts(warnings)}` : ''
      })`,
    );
    if (people > 0) button.append(el('span', styles.activeCount, countText(people, 99)));
    if (warnings > 0) {
      button.append(
        el('span', community.alertBadge, `!${warnings === 1 ? '' : countText(warnings, 9)}`),
      );
    }
    return L.divIcon({
      className: styles.markerHost,
      html: button,
      iconSize: [SINGLE_SIZE, SINGLE_SIZE],
      iconAnchor: [SINGLE_SIZE / 2, SINGLE_SIZE / 2],
      popupAnchor: [0, -SINGLE_SIZE / 2],
    });
  }

  function groupIcon(group: ClusterGroup<CruisingSpotSummary>): L.DivIcon {
    const text = options.text();
    const size = group.count >= 100 ? BIG_GROUP_SIZE : GROUP_SIZE;
    const button = el('button', styles.groupMarker, String(group.count));
    button.type = 'button';
    button.setAttribute(
      'aria-label',
      group.stack ? text.stack(group.count) : text.group(group.count),
    );
    return L.divIcon({
      className: styles.markerHost,
      html: button,
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2],
      popupAnchor: [0, -size / 2],
    });
  }

  /** The list of places at one spot, with a way back to the marker. */
  function openStack(group: ClusterGroup<CruisingSpotSummary>, keyboard: boolean) {
    const text = options.text();
    const box = el('div', styles.popup);
    box.append(el('strong', undefined, text.stackTitle(group.count)));
    const list = el('ul', styles.stackList);
    for (const spot of group.spots) {
      const item = el('li');
      const link = el('a', styles.popupLink, spot.name);
      link.href = `${options.spotBase}${spot.slug}`;
      item.append(link, ` · ${text.typeName(spot.type)}`);
      list.append(item);
    }
    box.append(list);
    const popup = L.popup({ maxWidth: 280 }).setLatLng([group.lat, group.lng]).setContent(box);
    popup.openOn(map);
    if (keyboard) {
      opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      list.querySelector('a')?.focus();
    }
  }

  function onGroupClick(group: ClusterGroup<CruisingSpotSummary>, event: L.LeafletMouseEvent) {
    // A click from the keyboard has no pointer position (`detail` 0).
    const keyboard = (event.originalEvent as MouseEvent | undefined)?.detail === 0;
    const bounds = L.latLngBounds([
      [group.bounds.south, group.bounds.west],
      [group.bounds.north, group.bounds.east],
    ]);
    const padding = L.point(48, 48);
    const fit = map.getBoundsZoom(bounds, false, padding);
    if (group.stack || fit <= map.getZoom()) {
      openStack(group, keyboard);
      return;
    }
    if (keyboard) refocus = { lat: group.lat, lng: group.lng };
    map.fitBounds(bounds, {
      padding: [48, 48],
      maxZoom: MAP_MAX_ZOOM,
      animate: !prefersReducedMotion(),
    });
  }

  /** What a marker shows, so one that hasn't changed is left alone (with its popup and focus). */
  function itemKey(item: ClusterItem<CruisingSpotSummary>): string {
    if (item.kind === 'group') {
      const { south, west, north, east } = item.bounds;
      return `${item.id}:${south},${west},${north},${east}`;
    }
    return `${item.id}:${here(item.id)}:${warned(item.id)}:${item.spot.name}`;
  }

  function createMarker(item: ClusterItem<CruisingSpotSummary>): L.Marker {
    if (item.kind === 'group') {
      const marker = L.marker([item.lat, item.lng], {
        icon: groupIcon(item),
        keyboard: false,
        zIndexOffset: 500,
      });
      marker.on('click', (event) => onGroupClick(item, event));
      return marker;
    }
    const spot = item.spot;
    const marker = L.marker([spot.lat, spot.lng], {
      icon: singleIcon(spot),
      keyboard: false,
      zIndexOffset: warned(spot.id) > 0 ? 2000 : here(spot.id) > 0 ? 1000 : 0,
    });
    // Not `bindPopup`: Leaflet also opens that one on the Enter key's `keypress`, and the click
    // that follows would toggle it shut.
    marker.on('click', (event) => {
      L.popup({ offset: [0, -SINGLE_SIZE / 2] })
        .setLatLng([spot.lat, spot.lng])
        .setContent(spotPopup(spot))
        .openOn(map);
      // Opened from the keyboard, the popup takes the focus; Escape gives it back.
      if ((event.originalEvent as MouseEvent | undefined)?.detail !== 0) return;
      opener = marker.getElement()?.querySelector('button') ?? null;
      requestAnimationFrame(() =>
        map.getContainer().querySelector<HTMLElement>('.leaflet-popup a')?.focus(),
      );
    });
    return marker;
  }

  function draw() {
    const spots = data.activeOnly ? data.spots.filter((spot) => here(spot.id) > 0) : data.spots;
    // Only what is on screen (and a little around it) gets a marker: nothing off screen to Tab to.
    const view = map.getBounds().pad(VIEW_PAD);
    const visible = (item: ClusterItem<CruisingSpotSummary>) =>
      [0, 360, -360].some((turn) => view.contains([item.lat, item.lng + turn]));
    const next = new Map(
      clusterSpots(spots, map.getZoom())
        .filter(visible)
        .map((item) => [itemKey(item), item] as const),
    );
    const focused = document.activeElement;
    let changed = false;
    // Only what differs is touched: panning inside the same groups leaves everything be.
    for (const [key, entry] of shown) {
      if (next.has(key)) continue;
      // What has the keyboard focus is about to go: remember where it was.
      if (!refocus && focused && entry.marker.getElement()?.contains(focused)) {
        refocus = { lat: entry.item.lat, lng: entry.item.lng };
      }
      layer.removeLayer(entry.marker);
      shown.delete(key);
      changed = true;
    }
    for (const [key, item] of next) {
      if (shown.has(key)) continue;
      const marker = createMarker(item);
      layer.addLayer(marker);
      shown.set(key, { item, marker });
      changed = true;
    }
    if (!refocus) return;
    const target = refocus;
    if (!changed) {
      refocus = null;
      return;
    }
    refocus = null;
    let best: HTMLElement | null = null;
    let distance = Infinity;
    for (const { item, marker } of shown.values()) {
      const d = (item.lat - target.lat) ** 2 + (item.lng - target.lng) ** 2;
      const node = marker.getElement();
      if (node && d < distance) {
        distance = d;
        best = node;
      }
    }
    best?.querySelector('button')?.focus();
  }

  // A settled view regroups: `moveend` follows every pan and zoom.
  map.on('moveend', draw);
  // Escape inside a popup closes it and gives the focus back to what opened it.
  const onKeyDown = (event: KeyboardEvent) => {
    const inPopup = document.activeElement?.closest('.leaflet-popup');
    if (event.key !== 'Escape' || !inPopup) return;
    map.closePopup();
    opener?.focus();
  };
  map.getContainer().addEventListener('keydown', onKeyDown);

  return {
    update(next) {
      data = next;
      draw();
    },
    destroy() {
      map.off('moveend', draw);
      map.getContainer().removeEventListener('keydown', onKeyDown);
      shown.clear();
      layer.clearLayers();
      layer.remove();
    },
  };
}
