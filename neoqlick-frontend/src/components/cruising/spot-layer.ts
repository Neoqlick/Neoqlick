import type { CruisingSpotSummary } from '@/lib/api/cruising';
import { formatRating, type CruisingSpotType } from '@/lib/cruising';
import {
  BIG_GROUP_FROM,
  BIG_GROUP_PX,
  clusterSpots,
  GROUP_PX,
  MAP_MAX_ZOOM,
  worldTurn,
  type ClusterGroup,
  type ClusterItem,
} from '@/lib/cruising-map';
import { anyOsmSpot, creditHtml, creditParts, ODBL_URL, OSM_COPYRIGHT_URL } from '@/lib/osm';
import styles from './Cruising.module.css';
import community from './CruisingCommunity.module.css';
import { L, prefersReducedMotion, TYPE_GLYPH } from './leaflet-shared';

/**
 * The markers of the spots on a Leaflet map, shared by the big map and a city's map: grouped by
 * `clusterSpots` whenever the view settles (not on every frame), each one a real button with its
 * own name, a group opening by zooming in and a stack of places at one spot opening a list. A
 * group never hides what its places carry: people there now and safety alerts show on it, in its
 * name and in its list.
 */

export type SpotLayerText = {
  view: string;
  reviews: (count: number) => string;
  noReviews: string;
  hereNow: (count: number) => string;
  alerts: (count: number) => string;
  /** "12 places, zoom in" */
  group: (count: number) => string;
  /** "12 places (3 here now, 2 safety alerts), zoom in" */
  groupDetails: (count: number, details: string) => string;
  /** "3 places at this point, show the list" */
  stack: (count: number) => string;
  stackDetails: (count: number, details: string) => string;
  /** The heading of that list. */
  stackTitle: (count: number) => string;
  typeName: (type: CruisingSpotType) => string;
  /** "Venue data © {osm} contributors · {odbl}": the credit of a place with OpenStreetMap data. */
  osmCredit: string;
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
/** The round badge of a single marker. */
const SINGLE_SIZE = 26;
/** What a fitted view leaves clear: the zoom buttons at the top left, the attribution below. */
const FIT_PAD_TOP_LEFT = L.point(72, 112);
const FIT_PAD_BOTTOM_RIGHT = L.point(48, 56);
/**
 * Room kept clear around a marker focused from the keyboard: more than the zoom buttons take at
 * the top left (they would hide it), and the attribution at the bottom right.
 */
const FOCUS_PAD_TOP_LEFT = L.point(84, 128);
const FOCUS_PAD_BOTTOM_RIGHT = L.point(64, 64);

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

/** The credit as a line of text with its two links, built as elements (never HTML). */
function creditLine(template: string): HTMLElement {
  const line = el('p', styles.popupCredit);
  for (const part of creditParts(template)) {
    if ('text' in part) {
      line.append(part.text);
      continue;
    }
    const link = el('a', styles.popupLink, part.label);
    link.href = part.link === 'osm' ? OSM_COPYRIGHT_URL : ODBL_URL;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    line.append(link);
  }
  return line;
}

function countText(count: number, max: number): string {
  return count > max ? `${max}+` : String(Math.max(0, Math.floor(count)));
}

type Item = ClusterItem<CruisingSpotSummary>;
type Entry = { item: Item; marker: L.Marker; latlng: L.LatLng };

export function createSpotLayer(
  map: L.Map,
  options: { spotBase: string; text: () => SpotLayerText },
): SpotLayer {
  const layer = L.layerGroup().addTo(map);
  const container = map.getContainer();
  let data: SpotLayerData = { spots: [] };
  let spotsById = new Map<string, CruisingSpotSummary>();
  /** Where to put the keyboard focus after the next draw (a keyboard user opened a group). */
  let refocus: { lat: number; lng: number } | null = null;
  /** The popup open now and the item it belongs to: it closes when that item leaves the map. */
  let open: { id: string; popup: L.Popup } | null = null;
  /** The markers on the map now. */
  const shown = new Map<string, Entry>();

  const here = (id: string) => data.active?.get(id) ?? 0;
  const warned = (id: string) => data.alerts?.get(id) ?? 0;
  const sum = (spots: readonly CruisingSpotSummary[], of: (id: string) => number) =>
    spots.reduce((total, spot) => total + of(spot.id), 0);
  const canAnimate = () => !prefersReducedMotion();

  /** What a place carries, as words: "3 here now, 2 safety alerts". */
  function details(people: number, warnings: number): string {
    const text = options.text();
    return [people > 0 ? text.hereNow(people) : '', warnings > 0 ? text.alerts(warnings) : '']
      .filter(Boolean)
      .join(', ');
  }

  function spotPopup(spot: CruisingSpotSummary): HTMLElement {
    const text = options.text();
    // The latest of what the map knows, not what the marker was made with.
    const now = spotsById.get(spot.id) ?? spot;
    const box = el('div', styles.popup);
    box.append(el('strong', undefined, now.name));
    box.append(
      el(
        'p',
        undefined,
        `${text.typeName(now.type)} · ${
          now.ratingCount > 0
            ? `${formatRating(now.ratingAvg)} (${text.reviews(now.ratingCount)})`
            : text.noReviews
        }`,
      ),
    );
    if (here(now.id) > 0) box.append(el('p', styles.popupActive, text.hereNow(here(now.id))));
    if (warned(now.id) > 0) {
      box.append(el('p', community.popupAlert, `⚠ ${text.alerts(warned(now.id))}`));
    }
    const link = el('a', styles.popupLink, text.view);
    link.href = `${options.spotBase}${now.slug}`;
    box.append(link);
    if (now.osm === true) box.append(creditLine(text.osmCredit));
    return box;
  }

  function badges(button: HTMLElement, people: number, warnings: number) {
    if (people > 0) button.append(el('span', styles.activeCount, countText(people, 99)));
    if (warnings > 0) {
      button.append(
        el('span', community.alertBadge, `!${warnings === 1 ? '' : countText(warnings, 9)}`),
      );
    }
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
    const extra = details(people, warnings);
    button.setAttribute(
      'aria-label',
      `${spot.name} (${text.typeName(spot.type)}${extra ? `, ${extra}` : ''})`,
    );
    button.title = spot.name;
    badges(button, people, warnings);
    return L.divIcon({
      className: styles.markerHost,
      html: button,
      iconSize: [SINGLE_SIZE, SINGLE_SIZE],
      iconAnchor: [SINGLE_SIZE / 2, SINGLE_SIZE / 2],
      popupAnchor: [0, -SINGLE_SIZE / 2],
    });
  }

  function groupLabel(group: ClusterGroup<CruisingSpotSummary>): string {
    const text = options.text();
    const extra = details(sum(group.spots, here), sum(group.spots, warned));
    if (group.stack) {
      return extra ? text.stackDetails(group.count, extra) : text.stack(group.count);
    }
    return extra ? text.groupDetails(group.count, extra) : text.group(group.count);
  }

  function groupIcon(group: ClusterGroup<CruisingSpotSummary>): L.DivIcon {
    const size = group.count >= BIG_GROUP_FROM ? BIG_GROUP_PX : GROUP_PX;
    const people = sum(group.spots, here);
    const warnings = sum(group.spots, warned);
    const button = el(
      'button',
      [
        styles.groupMarker,
        people > 0 ? styles.markerActive : '',
        warnings > 0 ? community.markerAlert : '',
      ]
        .filter(Boolean)
        .join(' '),
      String(group.count),
    );
    button.type = 'button';
    const label = groupLabel(group);
    button.setAttribute('aria-label', label);
    button.title = label;
    badges(button, people, warnings);
    return L.divIcon({
      className: styles.markerHost,
      html: button,
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2],
      popupAnchor: [0, -size / 2],
    });
  }

  function openPopup(id: string, popup: L.Popup, content: HTMLElement, keyboard: boolean) {
    popup.setContent(content).openOn(map);
    open = { id, popup };
    popup.once('remove', () => {
      if (open?.popup === popup) open = null;
    });
    if (!keyboard) return;
    // The popup's own content takes the focus, not whichever popup the map holds.
    requestAnimationFrame(() => content.querySelector<HTMLElement>('a')?.focus());
  }

  /** The list of places at one point, each with what it carries. */
  function openStack(group: ClusterGroup<CruisingSpotSummary>, at: L.LatLng, keyboard: boolean) {
    const text = options.text();
    const box = el('div', styles.popup);
    box.append(el('strong', undefined, text.stackTitle(group.count)));
    const list = el('ul', styles.stackList);
    for (const spot of group.spots) {
      const item = el('li');
      const link = el('a', styles.popupLink, spot.name);
      link.href = `${options.spotBase}${spot.slug}`;
      const extra = details(here(spot.id), warned(spot.id));
      item.append(link, ` · ${text.typeName(spot.type)}${extra ? ` · ${extra}` : ''}`);
      list.append(item);
    }
    box.append(list);
    if (anyOsmSpot(group.spots)) box.append(creditLine(text.osmCredit));
    openPopup(group.id, L.popup({ maxWidth: 280 }).setLatLng(at), box, keyboard);
  }

  function onGroupClick(
    group: ClusterGroup<CruisingSpotSummary>,
    at: L.LatLng,
    turn: number,
    event: L.LeafletMouseEvent,
  ) {
    // A click from the keyboard has no pointer position (`detail` 0).
    const keyboard = (event.originalEvent as MouseEvent | undefined)?.detail === 0;
    const bounds = L.latLngBounds(
      [group.bounds.south, group.bounds.west + turn],
      [group.bounds.north, group.bounds.east + turn],
    );
    const fit = map.getBoundsZoom(bounds, false, FIT_PAD_TOP_LEFT.add(FIT_PAD_BOTTOM_RIGHT));
    if (group.stack) {
      openStack(group, at, keyboard);
      return;
    }
    if (keyboard) refocus = { lat: group.lat, lng: at.lng };
    const animate = canAnimate();
    if (fit <= map.getZoom()) {
      // Fitting its box would not zoom (a wide group on a small screen): one step in instead.
      map.setView(at, Math.min(map.getZoom() + 1, MAP_MAX_ZOOM), { animate });
      return;
    }
    map.fitBounds(bounds, {
      paddingTopLeft: FIT_PAD_TOP_LEFT,
      paddingBottomRight: FIT_PAD_BOTTOM_RIGHT,
      maxZoom: MAP_MAX_ZOOM,
      animate,
    });
  }

  /**
   * What a marker shows, so one that hasn't changed is left alone (with its popup and focus):
   * every place of a group, what they carry, and the copy of the world it sits in.
   */
  function itemKey(item: Item, turn: number): string {
    if (item.kind === 'group') {
      const ids = item.spots.map((spot) => spot.id).join(',');
      const kind = item.stack ? 'stack' : 'group';
      return `${kind}:${ids}:${sum(item.spots, here)}:${sum(item.spots, warned)}:${turn}`;
    }
    const { id, type, name, ratingAvg, ratingCount } = item.spot;
    return `${id}:${type}:${name}:${ratingAvg}:${ratingCount}:${here(id)}:${warned(id)}:${turn}`;
  }

  function createMarker(item: Item, latlng: L.LatLng, turn: number): L.Marker {
    if (item.kind === 'group') {
      const people = sum(item.spots, here);
      const warnings = sum(item.spots, warned);
      const marker = L.marker(latlng, {
        icon: groupIcon(item),
        keyboard: false,
        zIndexOffset: warnings > 0 ? 2000 : people > 0 ? 1000 : 500,
      });
      marker.on('click', (event) => onGroupClick(item, latlng, turn, event));
      return marker;
    }
    const spot = item.spot;
    const marker = L.marker(latlng, {
      icon: singleIcon(spot),
      keyboard: false,
      zIndexOffset: warned(spot.id) > 0 ? 2000 : here(spot.id) > 0 ? 1000 : 0,
    });
    // Not `bindPopup`: Leaflet also opens that one on the Enter key's `keypress`, and the click
    // that follows would toggle it shut.
    marker.on('click', (event) => {
      const keyboard = (event.originalEvent as MouseEvent | undefined)?.detail === 0;
      const popup = L.popup({ offset: [0, -SINGLE_SIZE / 2] }).setLatLng(latlng);
      openPopup(spot.id, popup, spotPopup(spot), keyboard);
    });
    return marker;
  }

  function focusItem(id: string) {
    for (const { item, marker } of shown.values()) {
      if (item.id === id) marker.getElement()?.querySelector('button')?.focus();
    }
  }

  function draw() {
    const spots = data.activeOnly ? data.spots.filter((spot) => here(spot.id) > 0) : data.spots;
    const centerLng = map.getCenter().lng;
    // Only what is on screen (and a little around it) gets a marker: nothing off screen to Tab to.
    const view = map.getBounds().pad(VIEW_PAD);
    const next = new Map<string, { item: Item; latlng: L.LatLng; turn: number }>();
    for (const item of clusterSpots(spots, map.getZoom())) {
      // The copy of the world nearest the view's centre, so a place at 179.9° shows by a view
      // centred on −178° (and there only, so it is one marker, not one per copy).
      const turn = worldTurn(item.lng, centerLng);
      const latlng = L.latLng(item.lat, item.lng + turn);
      if (view.contains(latlng)) next.set(itemKey(item, turn), { item, latlng, turn });
    }
    const focused = document.activeElement;
    let changed = false;
    // Only what differs is touched: panning inside the same groups leaves everything be.
    for (const [key, entry] of shown) {
      if (next.has(key)) continue;
      // What has the keyboard focus is about to go: remember where it was.
      if (!refocus && focused && entry.marker.getElement()?.contains(focused)) {
        refocus = { lat: entry.latlng.lat, lng: entry.latlng.lng };
      }
      layer.removeLayer(entry.marker);
      shown.delete(key);
      changed = true;
    }
    for (const [key, { item, latlng, turn }] of next) {
      if (shown.has(key)) continue;
      const marker = createMarker(item, latlng, turn);
      layer.addLayer(marker);
      shown.set(key, { item, marker, latlng });
      changed = true;
    }
    // A popup of something no longer on the map has nothing to point at.
    if (open && ![...shown.values()].some((entry) => entry.item.id === open?.id)) {
      map.closePopup(open.popup);
    }
    if (!refocus) return;
    const target = refocus;
    refocus = null;
    if (!changed) return;
    let best: HTMLElement | null = null;
    let distance = Infinity;
    for (const { latlng, marker } of shown.values()) {
      const d = (latlng.lat - target.lat) ** 2 + (latlng.lng - target.lng) ** 2;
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
    if (event.key !== 'Escape' || !open) return;
    if (!document.activeElement?.closest('.leaflet-popup')) return;
    const id = open.id;
    map.closePopup(open.popup);
    focusItem(id);
  };
  // Whether the last thing the visitor did was point (mouse, touch, pen) rather than press a key.
  let pointing = false;
  const onPointer = () => {
    pointing = true;
  };
  const onKey = () => {
    pointing = false;
  };
  // A marker focused from the keyboard is brought fully into view, never left under an edge or
  // outside it. A click focuses too, and must not move the map from under the pointer.
  const onFocusIn = (event: FocusEvent) => {
    if (pointing) return;
    for (const { marker, latlng } of shown.values()) {
      if (marker.getElement()?.contains(event.target as Node)) {
        map.panInside(latlng, {
          paddingTopLeft: FOCUS_PAD_TOP_LEFT,
          paddingBottomRight: FOCUS_PAD_BOTTOM_RIGHT,
          animate: canAnimate(),
        });
        return;
      }
    }
  };
  container.addEventListener('keydown', onKeyDown);
  container.addEventListener('focusin', onFocusIn);
  document.addEventListener('pointerdown', onPointer, true);
  document.addEventListener('keydown', onKey, true);

  /** The credit now in the map's attribution, so it can be taken out again. */
  let credited: string | null = null;
  /**
   * While the map shows a place with OpenStreetMap data, the attribution says so, whichever tile
   * layer (Map or Satellite) is on: the credit never depends on the layer.
   */
  function credit() {
    const wanted = anyOsmSpot(data.spots) ? creditHtml(options.text().osmCredit) : null;
    if (wanted === credited) return;
    if (credited) map.attributionControl.removeAttribution(credited);
    if (wanted) map.attributionControl.addAttribution(wanted);
    credited = wanted;
  }

  return {
    update(next) {
      data = next;
      spotsById = new Map(next.spots.map((spot) => [spot.id, spot]));
      credit();
      draw();
    },
    destroy() {
      map.off('moveend', draw);
      container.removeEventListener('keydown', onKeyDown);
      container.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onKey, true);
      if (credited) map.attributionControl.removeAttribution(credited);
      credited = null;
      shown.clear();
      layer.clearLayers();
      layer.remove();
    },
  };
}
