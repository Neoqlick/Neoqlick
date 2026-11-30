'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef } from 'react';
import type { CruisingSpotSummary } from '@/lib/api/cruising';
import type { CruisingSpotType } from '@/lib/cruising';
import { boundsOf } from '@/lib/cruising-map';
import styles from './Cruising.module.css';
import { createMap } from './leaflet-shared';
import { createSpotLayer } from './spot-layer';

type LeafletCityMapProps = { spots: CruisingSpotSummary[]; spotBase: string; label: string };

/** A city's small map: its places with the big map's markers and grouping, fitted to them. */
export default function LeafletCityMap({ spots, spotBase, label }: LeafletCityMapProps) {
  const t = useTranslations('Cruising.map');
  const tt = useTranslations('Cruising.types');
  const container = useRef<HTMLElement>(null);
  const text = {
    view: t('viewSpot'),
    reviews: (count: number) => t('reviewsCount', { count }),
    noReviews: t('noReviews'),
    hereNow: (count: number) => t('hereNow', { count }),
    alerts: (count: number) => t('safetyAlerts', { count }),
    group: (count: number) => t('groupLabel', { count }),
    stack: (count: number) => t('stackLabel', { count }),
    stackTitle: (count: number) => t('stackTitle', { count }),
    typeName: (type: CruisingSpotType) => tt(type),
  };
  const textRef = useRef(text);
  useEffect(() => {
    textRef.current = text;
  });

  useEffect(() => {
    const element = container.current;
    const bounds = boundsOf(spots);
    if (!element || !bounds) return;
    const map = createMap(element, [bounds.south, bounds.west], 12, bounds);
    // A page to read: the wheel scrolls the page, not the map.
    map.scrollWheelZoom.disable();
    const layer = createSpotLayer(map, { spotBase, text: () => textRef.current });
    layer.update({ spots });
    return () => {
      layer.destroy();
      map.remove();
    };
  }, [spots, spotBase]);

  return <section ref={container} className={styles.cityMap} aria-label={label} />;
}
