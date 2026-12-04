import type { Viewport } from 'next';
import type { ReactNode } from 'react';

/**
 * The full-screen viewer draws under the notch and the home bar and pads its controls by the
 * safe-area insets, so it asks for `viewport-fit=cover`. That is set here, in this segment only:
 * in the shared layout it would change every page on every host (6.2.1.18 rule 8).
 */
export const viewport: Viewport = { viewportFit: 'cover' };

export default function FlashSegmentLayout({ children }: { children: ReactNode }) {
  return children;
}
