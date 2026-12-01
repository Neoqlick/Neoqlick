'use client';

import { useEffect } from 'react';
import { meFragmentUrl, type MeFragmentMap } from '@/lib/me-fragments';

/**
 * The old profile page was one long page with anchors that people bookmarked and a few messages
 * still link to. Fragments never reach the server, so this moves the browser to the page that
 * holds the section now; without JavaScript the home's list of sections does the same job. The map
 * is the app's own, and only the sections the person can open count.
 */
export function MeFragmentRedirect({
  map,
  sections,
}: {
  map: MeFragmentMap;
  sections: readonly string[];
}) {
  useEffect(() => {
    const move = () => {
      const url = meFragmentUrl(
        map,
        window.location,
        (id) => document.getElementById(id) !== null,
        sections,
      );
      if (url) window.location.replace(url);
    };
    move();
    window.addEventListener('hashchange', move);
    return () => window.removeEventListener('hashchange', move);
  }, [map, sections]);
  return null;
}
