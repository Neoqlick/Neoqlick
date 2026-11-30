'use client';

import { useEffect } from 'react';
import { meFragmentUrl } from '@/lib/cruising-profile';

/**
 * The old `/me` was one long page with anchors (`#health`, `#me-media`…) that members bookmarked
 * and a few messages still link to. Fragments never reach the server, so this moves the browser to
 * the section's page; without JavaScript the overview's links to every section do the same job.
 */
export function MeFragmentRedirect() {
  useEffect(() => {
    const move = () => {
      const url = meFragmentUrl(window.location, (id) => document.getElementById(id) !== null);
      if (url) window.location.replace(url);
    };
    move();
    window.addEventListener('hashchange', move);
    return () => window.removeEventListener('hashchange', move);
  }, []);
  return null;
}
