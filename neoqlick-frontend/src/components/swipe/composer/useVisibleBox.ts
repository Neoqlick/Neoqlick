'use client';

import { useEffect, useState } from 'react';
import { visibleBox, type VisibleBox } from '@/lib/flash-composer/viewport';

/**
 * The part of the screen the keyboard leaves: the visual viewport's top and height, kept up to
 * date while it resizes (the keyboard opening) and scrolls (Safari moving it). Null until it is
 * known, and where there is no `visualViewport`.
 */
export function useVisibleBox(): VisibleBox | null {
  const [box, setBox] = useState<VisibleBox | null>(null);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const read = () => setBox(visibleBox(viewport));
    read();
    viewport.addEventListener('resize', read);
    viewport.addEventListener('scroll', read);
    return () => {
      viewport.removeEventListener('resize', read);
      viewport.removeEventListener('scroll', read);
    };
  }, []);
  return box;
}
