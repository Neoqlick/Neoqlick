'use client';

import dynamic from 'next/dynamic';
import type { CruisingSpotSummary } from '@/lib/api/cruising';
import type { SatelliteConfig } from '@/lib/cruising-satellite';
import styles from './Cruising.module.css';

// Loaded in the browser only (Leaflet reads `window`), and only on a city's page.
const LeafletCityMap = dynamic(() => import('./LeafletCityMap'), {
  ssr: false,
  loading: () => <div className={styles.cityMap} aria-hidden="true" />,
});

/** The map of a city's places; the list under it says the same in text. */
export function CityMap(props: {
  spots: CruisingSpotSummary[];
  active?: Record<string, number>;
  alerts?: Record<string, number>;
  spotBase: string;
  label: string;
  /** The map token and routes for the Map / Satellite toggle; null draws no toggle. */
  satellite: SatelliteConfig | null;
}) {
  return <LeafletCityMap {...props} />;
}
