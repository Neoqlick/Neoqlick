import { useEffect, useState } from 'react';
import type { Measurer } from '@/lib/flash-composer/blocks';
import {
  createMeasurer,
  emojiMeasure,
  readFamilies,
  type Families,
} from '@/lib/flash-composer/overlay-canvas';

type DrawingTools = {
  families: Families | null;
  measure: Measurer | null;
  emoji: ((text: string) => number) | null;
};

/** The page's font stacks and a canvas to measure with (none where there is no 2D canvas). */
function drawingTools(): DrawingTools {
  if (typeof document === 'undefined') return { families: null, measure: null, emoji: null };
  const families = readFamilies(document.documentElement);
  return { families, measure: createMeasurer(families), emoji: emojiMeasure(families) };
}

/**
 * What the text and emoji over the photo are laid out with, read once, and a number that grows
 * when fonts finish loading: they change the width of the text, so the lines are laid out again.
 */
export function useDrawingTools(): { drawing: DrawingTools; fontsVersion: number } {
  const [drawing] = useState(drawingTools);
  const [fontsVersion, setFontsVersion] = useState(0);
  useEffect(() => {
    const fonts = document.fonts;
    if (!fonts?.addEventListener) return;
    const again = () => setFontsVersion((version) => version + 1);
    fonts.addEventListener('loadingdone', again);
    return () => fonts.removeEventListener('loadingdone', again);
  }, []);
  return { drawing, fontsVersion };
}
