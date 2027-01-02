'use client';

import { useCallback, useState, useSyncExternalStore, type ReactNode } from 'react';
import {
  readStoredLayer,
  retryDelaySeconds,
  SATELLITE_ATTRIBUTION,
  writeStoredLayer,
  type MapLayerName,
} from '@/lib/cruising-satellite';
import { tileSrc, type PlaceGrid } from '@/lib/swipe-places';
import styles from './PlaceMap.module.css';

export type PlaceMapLabels = {
  /** "Map of {name}", already filled in. */
  map: string;
  noMap: string;
  tileError: string;
  layerGroup: string;
  layerMap: string;
  layerSatellite: string;
  satellitePaused: string;
};

type PlaceMapProps = {
  grid: PlaceGrid;
  /** `/<locale>/swipe` or `/<locale>`: where `place-tile` lives. */
  base: string;
  mapToken: string | null;
  /** The API says the satellite view is on. */
  satellite: boolean;
  labels: PlaceMapLabels;
  /** OpenStreetMap's credit and the link its licence asks for: the page's text, in its language. */
  attribution: ReactNode;
};

const layerListeners = new Set<() => void>();
function subscribeToLayer(listener: () => void) {
  layerListeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    layerListeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}
const serverLayer = (): MapLayerName => 'map';

/** A tile asks once more, after at most this long, when the queue was busy. */
const RETRY_MAX_S = 3;

type TileProps = {
  src: string;
  onPaused: () => void;
  onBroken: () => void;
};

/**
 * One tile. If it fails, the same address is read once with `fetch` to learn why: a paused
 * satellite (429 and `X-Satellite`) hands the page back to the map; a busy queue (429) is asked
 * again once after its `Retry-After`; anything else is a grey square. Nothing is retried twice.
 */
function Tile({ src, onPaused, onBroken }: TileProps) {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);

  async function error() {
    if (attempt > 0) {
      setFailed(true);
      onBroken();
      return;
    }
    try {
      const response = await fetch(src, { cache: 'no-store' });
      if (response.status === 429 && response.headers.get('X-Satellite') === 'paused') {
        return onPaused();
      }
      if (response.status === 429 || response.ok) {
        const wait = Math.min(RETRY_MAX_S, retryDelaySeconds(response.headers.get('Retry-After')));
        await new Promise((resolve) => setTimeout(resolve, response.ok ? 0 : wait * 1000));
        return setAttempt(1);
      }
    } catch {
      // The network is down: it is a grey square like any other failure.
    }
    setFailed(true);
    onBroken();
  }

  if (failed) return <span className={styles.tile} data-failed="true" />;
  return (
    // A tile of our own route, drawn for its picture only: a decoration of the map's text.
    // oxlint-disable-next-line nextjs/no-img-element
    <img
      key={attempt}
      className={styles.tile}
      src={attempt > 0 ? `${src}&r=1` : src}
      alt=""
      width={256}
      height={256}
      decoding="async"
      referrerPolicy="no-referrer"
      draggable={false}
      onError={error}
    />
  );
}

/**
 * A place's map: nine tiles at one zoom around it, a marker, no panning and nothing beyond the nine
 * (the API serves those and no others). The Map / Satellite toggle is the one of Cruising, with the
 * same remembered choice; OpenStreetMap's credit is always on the page, with Esri's beside it on the satellite.
 */
export function PlaceMap({ grid, base, mapToken, satellite, labels, attribution }: PlaceMapProps) {
  // The remembered layer is read from the browser's storage; the server's HTML says Map.
  const stored = useSyncExternalStore(subscribeToLayer, readStoredLayer, serverLayer);
  const [paused, setPaused] = useState(false);
  const [broken, setBroken] = useState(false);

  const layer: MapLayerName = satellite && !paused ? stored : 'map';
  const onPaused = useCallback(() => setPaused(true), []);
  const onBroken = useCallback(() => setBroken(true), []);

  // The place's name and kind come from OpenStreetMap: its credit is on the page whatever is drawn
  // (no map, the map, the satellite, which adds Esri's).
  const credit = (
    <p className={styles.attribution}>
      {attribution}
      {layer === 'satellite' && mapToken ? ` · ${SATELLITE_ATTRIBUTION}` : null}
    </p>
  );
  if (!mapToken) {
    return (
      <div className={styles.map}>
        <p>{labels.noMap}</p>
        {credit}
      </div>
    );
  }

  const apiLayer = layer === 'satellite' ? 'sat' : 'osm';
  return (
    <div className={styles.map}>
      <figure className={styles.frame} aria-label={labels.map}>
        <div className={styles.grid}>
          {grid.tiles.map((tile, at) =>
            tile ? (
              <Tile
                key={`${apiLayer}:${tile.x}:${tile.y}`}
                src={tileSrc(base, apiLayer, tile, mapToken)}
                onPaused={onPaused}
                onBroken={onBroken}
              />
            ) : (
              <span key={`blank:${at}`} className={styles.tile} data-failed="true" />
            ),
          )}
        </div>
        <span
          className={styles.marker}
          aria-hidden="true"
          style={{ left: `${grid.marker.x * 100}%`, top: `${grid.marker.y * 100}%` }}
        />
      </figure>
      {satellite ? (
        <fieldset className={styles.layers}>
          <legend className="visually-hidden">{labels.layerGroup}</legend>
          {(['map', 'satellite'] as const).map((name) => (
            <button
              key={name}
              type="button"
              className={styles.layer}
              aria-pressed={layer === name}
              onClick={() => {
                setPaused(false);
                setBroken(false);
                writeStoredLayer(name);
                for (const listener of layerListeners) listener();
              }}
            >
              {name === 'map' ? labels.layerMap : labels.layerSatellite}
            </button>
          ))}
        </fieldset>
      ) : null}
      {paused ? <output>{labels.satellitePaused}</output> : null}
      {broken ? <output>{labels.tileError}</output> : null}
      {credit}
    </div>
  );
}
