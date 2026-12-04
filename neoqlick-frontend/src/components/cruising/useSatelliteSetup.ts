'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, type RefObject } from 'react';
import type { SatelliteConfig } from '@/lib/cruising-satellite';
import type { SatelliteSetup } from './leaflet-shared';

/**
 * The Map / Satellite toggle's setup for `createMap`: the page's token and routes with the
 * control's texts in the page's language. A ref, read when the map is built, so a new token or
 * a language change never rebuilds the map. `null` when the page has no satellite to offer.
 */
export function useSatelliteSetup(
  config: SatelliteConfig | null | undefined,
): RefObject<SatelliteSetup | null> {
  const t = useTranslations('Cruising.map');
  const setup: SatelliteSetup | null = config
    ? {
        config,
        labels: {
          group: t('layerGroup'),
          map: t('layerMap'),
          satellite: t('layerSatellite'),
          paused: t('satellitePaused'),
          unavailable: t('satelliteUnavailable'),
        },
      }
    : null;
  const ref = useRef(setup);
  useEffect(() => {
    ref.current = setup;
  });
  return ref;
}
