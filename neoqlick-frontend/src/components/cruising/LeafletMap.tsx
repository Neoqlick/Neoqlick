'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState } from 'react';
import type { CruisingSpotSummary } from '@/lib/api/cruising';
import {
  activeCounts,
  boundsToBboxes,
  formatBbox,
  snapBbox,
  mergeSpots,
  MIN_RATINGS,
  roundCoordinate,
  SPOT_TAGS,
  SPOT_TYPES,
  type Bbox,
  type CruisingSpotTag,
  type CruisingSpotType,
  type MapView,
} from '@/lib/cruising';
import { alertCounts } from '@/lib/cruising-community';
import { createViewMemory, pickInitialView, readStoredView } from '@/lib/cruising-map';
import type { SatelliteConfig } from '@/lib/cruising-satellite';
import styles from './Cruising.module.css';
import community from './CruisingCommunity.module.css';
import { ChoiceRow } from '@/components/ui/ChoiceRow';
import { createMap, L, prefersReducedMotion, TYPE_GLYPH } from './leaflet-shared';
import { MapSearch } from './MapSearch';
import { createSpotLayer, type SpotLayer } from './spot-layer';
import { useSatelliteSetup } from './useSatelliteSetup';

type LeafletMapProps = {
  /** The BFF route that answers with the spots in a box (never the API itself). */
  endpoint: string;
  /** The BFF route of the search box. */
  searchEndpoint: string;
  /**
   * The BFF route of "active now", only for members who have entered; null otherwise, and then
   * nothing about presence is asked for or shown.
   */
  activeEndpoint: string | null;
  /**
   * The BFF route of the spots with active safety alerts, only for members who have
   * entered; null otherwise.
   */
  alertsEndpoint: string | null;
  /** `/es/spots/` (the spot's slug follows) and `/es/new` on this host. */
  spotBase: string;
  proposeBase: string;
  initial: MapView;
  /** The map token and routes for the Map / Satellite toggle; null draws no toggle. */
  satellite: SatelliteConfig | null;
};

type Load = { status: 'loading' | 'ready' | 'error'; truncated: boolean };
type Locate = 'idle' | 'busy' | 'denied' | 'unsupported';

/** How long the map rests after moving before it asks for the spots in view. */
const MOVE_DELAY_MS = 350;
/** How often "active now" is asked again while the map stays still. */
const ACTIVE_EVERY_MS = 60_000;
/** The closest a chosen city is shown (a city with one spot would otherwise fill the screen). */
const PLACE_MAX_ZOOM = 14;

/**
 * The Leaflet map of /map. When it stops moving it asks the route handler for the spots in view;
 * a marker's popup links to the spot's page, and a click offers "Propose a spot here". "Locate me"
 * asks the browser for the position and only centres the map: nothing is sent anywhere.
 */
export default function LeafletMap({
  endpoint,
  searchEndpoint,
  activeEndpoint,
  alertsEndpoint,
  spotBase,
  proposeBase,
  initial,
  satellite,
}: LeafletMapProps) {
  const t = useTranslations('Cruising.map');
  const satelliteRef = useSatelliteSetup(satellite);
  const tt = useTranslations('Cruising.types');
  const tosm = useTranslations('Cruising.osm');
  const tg = useTranslations('Cruising.tags');
  const filterId = useId();
  const tagsId = useId();
  const ratingId = useId();
  const activeId = useId();
  const filtersId = useId();
  const container = useRef<HTMLElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerRef = useRef<SpotLayer | null>(null);
  /** What the map keeps of its view; "Locate me" suspends it (the position is never kept). */
  const memoryRef = useRef<ReturnType<typeof createViewMemory> | null>(null);
  const reload = useRef<() => void>(() => undefined);
  const [type, setType] = useState('');
  const typeRef = useRef('');
  const [minRating, setMinRating] = useState('');
  const minRatingRef = useRef('');
  /** Only spots with all of these tags. */
  const [tags, setTags] = useState<CruisingSpotTag[]>([]);
  const tagsRef = useRef<CruisingSpotTag[]>([]);
  const [activeOnly, setActiveOnly] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersCount = tags.length + (activeOnly ? 1 : 0);
  /** Spot id → people there now, for entered members only. */
  const [active, setActive] = useState<Map<string, number>>(() => new Map());
  /** Spot id → active safety alerts, for entered members only. */
  const [alerts, setAlerts] = useState<Map<string, number>>(() => new Map());
  const [spots, setSpots] = useState<CruisingSpotSummary[]>([]);
  const [load, setLoad] = useState<Load>({ status: 'loading', truncated: false });
  const [locate, setLocate] = useState<Locate>('idle');

  // Texts the markers and popups are built with, kept current without rebuilding the map.
  const labels = {
    view: t('viewSpot'),
    propose: t('proposeHere'),
    proposeNote: t('proposeNote'),
    reviews: (count: number) => t('reviewsCount', { count }),
    noReviews: t('noReviews'),
    hereNow: (count: number) => t('hereNow', { count }),
    alerts: (count: number) => t('safetyAlerts', { count }),
    group: (count: number) => t('groupLabel', { count }),
    groupDetails: (count: number, details: string) => t('groupDetails', { count, details }),
    stack: (count: number) => t('stackLabel', { count }),
    stackDetails: (count: number, details: string) => t('stackDetails', { count, details }),
    stackTitle: (count: number) => t('stackTitle', { count }),
    typeName: (type: CruisingSpotType) => tt(type),
    osmCredit: tosm.raw('credit') as string,
  };
  const labelsRef = useRef(labels);
  useEffect(() => {
    labelsRef.current = labels;
  });
  const [startLat, startLng] = initial.center;
  const startZoom = initial.zoom;
  // Plain numbers, so the map isn't rebuilt by a new object with the same box.
  const south = initial.bounds?.south;
  const west = initial.bounds?.west;
  const north = initial.bounds?.north;
  const east = initial.bounds?.east;
  const startLocated = initial.located;

  // The map, once (again only if the page is opened on another starting view).
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    // The address's view, else this tab's last one (never sent anywhere), else the live spots.
    const view = pickInitialView(
      {
        center: [startLat, startLng],
        zoom: startZoom,
        located: startLocated,
        bounds:
          south === undefined || west === undefined || north === undefined || east === undefined
            ? null
            : { south, west, north, east },
      },
      readStoredView(),
    );
    const map = createMap(element, view.center, view.zoom, view.bounds, satelliteRef.current);
    const layer = createSpotLayer(map, { spotBase, text: () => labelsRef.current });
    mapRef.current = map;
    layerRef.current = layer;

    // The pending reload after a move and the request in flight (aborted by the next one). Kept as
    // properties: the handlers run after render, where reassigning a variable isn't allowed.
    const pending: {
      timer?: ReturnType<typeof setTimeout>;
      controller?: AbortController;
      activeController?: AbortController;
      alertsController?: AbortController;
      cells?: Bbox[];
    } = {};

    // Who is where now, for the same grid cells as the spots: entered members only.
    const fetchActive = async () => {
      const cells = pending.cells;
      if (!activeEndpoint || !cells) return;
      pending.activeController?.abort();
      const current = new AbortController();
      pending.activeController = current;
      try {
        const results = await Promise.all(
          cells.map(async (box) => {
            const params = new URLSearchParams({ bbox: formatBbox(box) });
            const response = await fetch(`${activeEndpoint}?${params}`, {
              signal: current.signal,
            });
            if (!response.ok) throw new Error(String(response.status));
            return (await response.json()) as { items: { spotId: string; here: number }[] };
          }),
        );
        setActive(activeCounts(results));
      } catch (error) {
        if (current.signal.aborted) return;
        console.warn('Cruising: who is active now could not be loaded', error);
      }
    };

    // The spots with active safety alerts, for the same grid cells: entered members only.
    const fetchAlerts = async () => {
      const cells = pending.cells;
      if (!alertsEndpoint || !cells) return;
      pending.alertsController?.abort();
      const current = new AbortController();
      pending.alertsController = current;
      try {
        const results = await Promise.all(
          cells.map(async (box) => {
            const params = new URLSearchParams({ bbox: formatBbox(box) });
            const response = await fetch(`${alertsEndpoint}?${params}`, {
              signal: current.signal,
            });
            if (!response.ok) throw new Error(String(response.status));
            return (await response.json()) as { items: { spotId: string; alerts: number }[] };
          }),
        );
        setAlerts(alertCounts(results));
      } catch (error) {
        if (current.signal.aborted) return;
        console.warn('Cruising: the safety alerts could not be loaded', error);
      }
    };

    const fetchView = async () => {
      const bounds = map.getBounds();
      const boxes = boundsToBboxes(
        bounds.getWest(),
        bounds.getSouth(),
        bounds.getEast(),
        bounds.getNorth(),
      );
      // Whole grid cells only: a request never reveals where the view is centred.
      const cells = boxes.map((box) => snapBbox(box));
      pending.cells = cells;
      void fetchActive();
      void fetchAlerts();
      pending.controller?.abort();
      const current = new AbortController();
      pending.controller = current;
      setLoad((state) => ({ ...state, status: 'loading' }));
      try {
        const results = await Promise.all(
          cells.map(async (box) => {
            const params = new URLSearchParams({ bbox: formatBbox(box) });
            if (typeRef.current) params.set('type', typeRef.current);
            if (minRatingRef.current) params.set('minRating', minRatingRef.current);
            if (tagsRef.current.length > 0) params.set('tags', tagsRef.current.join(','));
            const response = await fetch(`${endpoint}?${params}`, { signal: current.signal });
            if (!response.ok) throw new Error(String(response.status));
            return (await response.json()) as {
              items: CruisingSpotSummary[];
              truncated: boolean;
            };
          }),
        );
        setSpots(results.reduce<CruisingSpotSummary[]>((all, r) => mergeSpots(all, r.items), []));
        setLoad({ status: 'ready', truncated: results.some((result) => result.truncated) });
      } catch (error) {
        if (current.signal.aborted) return;
        setLoad({ status: 'error', truncated: false });
        console.warn('Cruising: the spots could not be loaded', error);
      }
    };
    reload.current = () => {
      clearTimeout(pending.timer);
      void fetchView();
    };

    const onMoveEnd = () => {
      clearTimeout(pending.timer);
      pending.timer = setTimeout(() => void fetchView(), MOVE_DELAY_MS);
    };
    const onClick = (event: L.LeafletMouseEvent) => {
      const point = event.latlng.wrap();
      const lat = roundCoordinate(point.lat);
      const lng = roundCoordinate(point.lng);
      const box = document.createElement('div');
      box.className = styles.popup ?? '';
      const link = document.createElement('a');
      link.href = `${proposeBase}?lat=${lat}&lng=${lng}`;
      link.textContent = labelsRef.current.propose;
      link.className = styles.popupLink ?? '';
      const note = document.createElement('p');
      note.textContent = labelsRef.current.proposeNote;
      box.append(link, note);
      L.popup().setLatLng(point).setContent(box).openOn(map);
    };
    // Kept for the next visit to this page in this tab.
    const memory = createViewMemory();
    memoryRef.current = memory;
    const remember = () => {
      const center = map.getCenter();
      memory.remember({ lat: center.lat, lng: center.lng, zoom: map.getZoom() });
    };
    map.on('moveend', onMoveEnd);
    map.on('moveend', remember);
    map.on('click', onClick);
    void fetchView();
    const activeTimer = activeEndpoint
      ? setInterval(() => void fetchActive(), ACTIVE_EVERY_MS)
      : undefined;
    const alertsTimer = alertsEndpoint
      ? setInterval(() => void fetchAlerts(), ACTIVE_EVERY_MS)
      : undefined;

    return () => {
      clearTimeout(pending.timer);
      clearInterval(activeTimer);
      clearInterval(alertsTimer);
      pending.controller?.abort();
      pending.activeController?.abort();
      pending.alertsController?.abort();
      map.off('moveend', onMoveEnd);
      map.off('moveend', remember);
      map.off('click', onClick);
      layer.destroy();
      memoryRef.current = null;
      map.remove();
      mapRef.current = null;
      layerRef.current = null;
    };
  }, [
    endpoint,
    activeEndpoint,
    alertsEndpoint,
    proposeBase,
    spotBase,
    startLat,
    startLng,
    startZoom,
    south,
    west,
    north,
    east,
    startLocated,
    satelliteRef,
  ]);

  // The markers, whenever the spots in view change.
  useEffect(() => {
    layerRef.current?.update({ spots, active, alerts, activeOnly });
  }, [spots, active, alerts, activeOnly]);

  function changeType(value: string) {
    setType(value);
    typeRef.current = value;
    reload.current();
  }

  function changeMinRating(value: string) {
    setMinRating(value);
    minRatingRef.current = value;
    reload.current();
  }

  function toggleTag(tag: CruisingSpotTag, on: boolean) {
    const next = SPOT_TAGS.filter((each) => (each === tag ? on : tagsRef.current.includes(each)));
    setTags(next);
    tagsRef.current = next;
    reload.current();
  }

  /** A city chosen in the search: the map shows the box around its spots. */
  function showPlace([minLng, minLat, maxLng, maxLat]: [number, number, number, number]) {
    // A view of its own, not derived from the device's position: kept again. Whatever the
    // position was still animating is stopped first, so its last move isn't kept.
    mapRef.current?.stop();
    memoryRef.current?.resume();
    mapRef.current?.fitBounds(
      [
        [minLat, minLng],
        [maxLat, maxLng],
      ],
      { maxZoom: PLACE_MAX_ZOOM, padding: [24, 24], animate: !prefersReducedMotion() },
    );
  }

  const hereAt = (id: string) => active.get(id) ?? 0;
  const shown = activeOnly ? spots.filter((spot) => hereAt(spot.id) > 0) : spots;
  // The text list is the alternative to the map: what carries a safety alert comes first (then
  // where people are), so the cut at 50 never drops it.
  const listed = [...shown].sort(
    (a, b) => (alerts.get(b.id) ?? 0) - (alerts.get(a.id) ?? 0) || hereAt(b.id) - hereAt(a.id),
  );

  function locateMe() {
    if (!('geolocation' in navigator)) {
      setLocate('unsupported');
      return;
    }
    setLocate('busy');
    // The position only centres the map in this browser; it is never sent to any server.
    navigator.geolocation.getCurrentPosition(
      (position) => {
        // From here every view derives from the position: none is kept (and the last one is
        // erased) until a search gives a view of its own or the page is opened again.
        memoryRef.current?.suspend();
        mapRef.current?.setView([position.coords.latitude, position.coords.longitude], 13, {
          // A zoom still running when a search resumes the memory would end on the position and
          // be written down.
          animate: false,
        });
        setLocate('idle');
      },
      () => setLocate('denied'),
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 60_000 },
    );
  }

  return (
    <div className={styles.mapWrap}>
      {/* One compact toolbar over the map: search, filters, "locate me" and the count. */}
      <div className={styles.mapToolbar}>
        <MapSearch endpoint={searchEndpoint} spotBase={spotBase} onPlace={showPlace} />
        <div className={styles.mapControls}>
          <div className={styles.mapFilter}>
            <label htmlFor={filterId} className={styles.srOnly}>
              {t('filter')}
            </label>
            <select
              id={filterId}
              value={type}
              onChange={(event) => changeType(event.target.value)}
              className={styles.select}
            >
              <option value="">{t('allTypes')}</option>
              {SPOT_TYPES.map((value) => (
                <option key={value} value={value}>
                  {tt(value)}
                </option>
              ))}
            </select>
          </div>
          <div className={styles.mapFilter}>
            <label htmlFor={ratingId} className={styles.srOnly}>
              {t('minRating')}
            </label>
            <select
              id={ratingId}
              value={minRating}
              onChange={(event) => changeMinRating(event.target.value)}
              className={styles.select}
            >
              <option value="">{t('anyRating')}</option>
              {MIN_RATINGS.map((value) => (
                <option key={value} value={String(value)}>
                  {t('ratingAtLeast', { rating: value })}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            className={styles.filtersToggle}
            aria-expanded={filtersOpen}
            aria-controls={filtersId}
            onClick={() => setFiltersOpen((open) => !open)}
          >
            {filtersCount > 0 ? t('filtersChosen', { count: filtersCount }) : t('filtersButton')}
          </button>
          {/* On a phone the tags and "active now" are behind the Filters button; from 40rem up they
              sit in the row as they always did. */}
          <div
            id={filtersId}
            className={`${styles.filtersPanel} ${filtersOpen ? styles.filtersPanelOpen : ''}`}
          >
            <details className={styles.tagFilter}>
              <summary>
                {tags.length > 0 ? t('tagsChosen', { count: tags.length }) : t('tagsFilter')}
              </summary>
              <fieldset className={styles.tagFilterList}>
                <legend className={styles.srOnly}>{t('tagsLegend')}</legend>
                {SPOT_TAGS.map((tag) => (
                  <ChoiceRow
                    key={tag}
                    id={`${tagsId}-${tag}`}
                    label={tg(tag)}
                    checked={tags.includes(tag)}
                    onChange={(event) => toggleTag(tag, event.target.checked)}
                  />
                ))}
              </fieldset>
            </details>
            {activeEndpoint ? (
              <ChoiceRow
                id={activeId}
                className={styles.activeToggle}
                label={t('activeOnly')}
                checked={activeOnly}
                onChange={(event) => setActiveOnly(event.target.checked)}
              />
            ) : null}
          </div>
          <button
            type="button"
            className={styles.mapButton}
            onClick={locateMe}
            disabled={locate === 'busy'}
          >
            {locate === 'busy' ? t('locating') : t('locate')}
          </button>
          <output className={styles.mapStatus}>
            {load.status === 'loading' ? t('loading') : null}
            {load.status === 'error' ? t('loadError') : null}
            {load.status === 'ready' && load.truncated ? t('truncated') : null}
            {load.status === 'ready' && !load.truncated && !activeOnly
              ? t('count', { count: spots.length })
              : null}
            {load.status === 'ready' && !load.truncated && activeOnly
              ? t('activeCount', { count: shown.length })
              : null}
          </output>
        </div>
      </div>
      {locate === 'denied' || locate === 'unsupported' ? (
        <p className={styles.mapNotice} role="alert">
          {t(locate === 'denied' ? 'locateDenied' : 'locateUnsupported')}
        </p>
      ) : null}
      <section ref={container} className={styles.map} aria-label={t('mapLabel')} />
      <p className={styles.mapHint}>{t('locateNote')}</p>
      <ul className={styles.legend} aria-label={t('legend')}>
        {SPOT_TYPES.map((value) => (
          <li key={value}>
            <span className={`${styles.legendMark} ${styles[`marker${value}`] ?? ''}`}>
              {TYPE_GLYPH[value]}
            </span>{' '}
            {tt(value)}
          </li>
        ))}
        {activeEndpoint ? (
          <li>
            <span className={`${styles.legendMark} ${styles.legendActive}`} aria-hidden="true" />{' '}
            {t('activeLegend')}
          </li>
        ) : null}
        {alertsEndpoint ? (
          <li>
            <span className={community.legendAlert} aria-hidden="true">
              !
            </span>{' '}
            {t('safetyLegend')}
          </li>
        ) : null}
      </ul>
      {shown.length > 0 ? (
        <details className={styles.inView}>
          <summary>{t('listInView', { count: shown.length })}</summary>
          <ul>
            {listed.slice(0, 50).map((spot) => (
              <li key={spot.id}>
                <a href={`${spotBase}${spot.slug}`}>{spot.name}</a> · {tt(spot.type)}
                {hereAt(spot.id) > 0 ? ` · ${t('hereNow', { count: hereAt(spot.id) })}` : null}
                {(alerts.get(spot.id) ?? 0) > 0
                  ? ` · ${t('safetyAlerts', { count: alerts.get(spot.id) ?? 0 })}`
                  : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
