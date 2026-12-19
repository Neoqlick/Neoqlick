import type { Viewport } from 'next';
import type { ReactNode } from 'react';

/**
 * The composer is a full-screen layer drawn under the notch and the home bar, so it asks for
 * `viewport-fit=cover`, in this segment only (as the viewer does).
 */
export const viewport: Viewport = { viewportFit: 'cover' };

export default function FlashCreateLayout({ children }: { children: ReactNode }) {
  return children;
}
