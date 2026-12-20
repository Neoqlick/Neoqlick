'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef } from 'react';
import type { CruisingSpotSummary } from '@/lib/api/cruising';
import type { CruisingSpotType } from '@/lib/cruising';
import { boundsOf } from '@/lib/cruising-map';
import type { SatelliteConfig } from '@/lib/cruising-satellite';
import styles from './Cruising.module.css';
import { createMap } from './leaflet-shared';
import { createSpotLayer, type SpotLayer } from './spot-layer';
import { useSatelliteSetup } from './useSatelliteSetup';

type LeafletCityMapProps = {
  spots: CruisingSpotSummary[];
  /** Spot id → people there now, for members who have entered; else left out. */
  active?: Record<string, number>;
  /** Spot id → active safety alerts, for members who have entered; else left out. */
  alerts?: Record<string, number>;
  spotBase: string;
  label: string;
  satellite: SatelliteConfig | null;
};

/** A city's small map: its places with the big map's markers and grouping, fitted to them. */
export default function LeafletCityMap({
  spots,
  active,
  alerts,
  spotBase,
  label,
  satellite,
}: LeafletCityMapProps) {
  const t = useTranslations('Cruising.map');
  const satelliteRef = useSatelliteSetup(satellite);
  const tt = useTranslations('Cruising.types');
  const tosm = useTranslations('Cruising.osm');
  const container = useRef<HTMLElement>(null);
  const layerRef = useRef<SpotLayer | null>(null);
  const text = {
    view: t('viewSpot'),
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
  const textRef = useRef(text);
  useEffect(() => {
    textRef.current = text;
  });
  const spotsRef = useRef(spots);
  useEffect(() => {
    spotsRef.current = spots;
  });
  // The map is built again only when the places themselves change, not their array.
  const places = spots.map((spot) => spot.id).join(',');

  useEffect(() => {
    const element = container.current;
    const bounds = boundsOf(spotsRef.current);
    if (!element || !bounds) return;
    const map = createMap(element, [bounds.south, bounds.west], 12, bounds, satelliteRef.current);
    // A page to read: the wheel scrolls the page, not the map.
    map.scrollWheelZoom.disable();
    const layer = createSpotLayer(map, { spotBase, text: () => textRef.current });
    layerRef.current = layer;
    return () => {
      layerRef.current = null;
      layer.destroy();
      map.remove();
    };
  }, [places, spotBase, satelliteRef]);

  // The markers: the places and what they carry, redrawn when either changes.
  useEffect(() => {
    layerRef.current?.update({
      spots,
      active: new Map(Object.entries(active ?? {})),
      alerts: new Map(Object.entries(alerts ?? {})),
    });
  }, [spots, active, alerts, places, spotBase]);

  return <section ref={container} className={styles.cityMap} aria-label={label} />;
}
