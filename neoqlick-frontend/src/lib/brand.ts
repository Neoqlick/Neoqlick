/**
 * What identifies Neoqlick: name, contact address, share image, icons and the browser's colour.
 * Constants only, safe for the server and the browser.
 */
import type { Metadata } from 'next';

export const SITE_NAME = 'Neoqlick';
export const CONTACT_EMAIL = 'hello@neoqlick.com';

export const BRAND = {
  /** The name as written in running text. */
  name: SITE_NAME,
  /** The lowercase wordmark. */
  wordmark: 'neoqlick',
  email: CONTACT_EMAIL,
  /** The default share image (path in `public/`), its alt text. */
  ogImage: { url: '/neoqlick/og-image.png', width: 1200, height: 630, alt: 'Neoqlick' },
  /** Favicons and the home-screen icon. */
  icons: {
    icon: [
      { url: '/neoqlick/favicon.ico', sizes: 'any' },
      { url: '/neoqlick/svg/favicon.svg', type: 'image/svg+xml' },
    ],
    apple: '/neoqlick/png/apple-touch-icon.png',
  } satisfies NonNullable<Metadata['icons']>,
  /** The browser UI colour of the manifest. */
  themeColor: '#7c3aed',
} as const;

/** The installable apps' icons: the mark on night. */
export const NEOQLICK_APP_ICONS = [
  { src: '/neoqlick/png/favicon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
  { src: '/neoqlick/png/favicon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
  {
    src: '/neoqlick/maskable-192.png',
    sizes: '192x192',
    type: 'image/png',
    purpose: 'maskable',
  },
  {
    src: '/neoqlick/maskable-512.png',
    sizes: '512x512',
    type: 'image/png',
    purpose: 'maskable',
  },
] as const;
