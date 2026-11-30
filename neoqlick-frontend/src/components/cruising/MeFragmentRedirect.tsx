'use client';

import { useEffect } from 'react';
import { meFragmentUrl, type MeSection } from '@/lib/cruising-profile';

/**
 * The old `/me` was one long page with anchors (`#health`, `#me-media`…) that members bookmarked
 * and a few messages still link to. Fragments never reach the server, so this moves the browser to
 * the section's page; without JavaScript the overview's links to every section do the same job.
 * Only sections the member can open count: otherwise the page they are sent to would send them
 * back here with the same fragment.
 */
export function MeFragmentRedirect({ sections }: { sections: MeSection[] }) {
  useEffect(() => {
    const move = () => {
      const url = meFragmentUrl(
        window.location,
        (id) => document.getElementById(id) !== null,
        sections,
      );
      if (url) window.location.replace(url);
    };
    move();
    window.addEventListener('hashchange', move);
    return () => window.removeEventListener('hashchange', move);
  }, [sections]);
  return null;
}
