/**
 * What identifies Neoqlick: name, contact address, share image, icons and the browser's colour.
 * Constants only, safe for the server and the browser.
 */
import type { Metadata } from 'next';

export const SITE_NAME = 'Neoqlick';

/**
 * The brand's colours for the places a stylesheet cannot reach: the logo's paths, the share image
 * (drawn by a renderer that does not read CSS variables), the manifests and the browser's chrome.
 * The same values as `src/styles/tokens.css`, which `src/styles/tokens.test.ts` checks; every
 * other colour in the sources is a token.
 */
export const BRAND_COLORS = {
  violet: '#7c3aed',
  lavender: '#a78bfa',
  coral: '#ff5a7a',
  grape: '#2b0f4d',
  night: '#1a1033',
  ink: '#160f2b',
  white: '#ffffff',
  /** Secondary text on night (`--color-muted-on-ink`). */
  mutedOnInk: '#cfc7e3',
} as const;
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
      { url: '/neoqlick/png/favicon-192.png', sizes: '192x192', type: 'image/png' },
    ],
    apple: '/neoqlick/png/apple-touch-icon.png',
  } satisfies NonNullable<Metadata['icons']>,
  /** The installed app's window colour (manifest `theme_color`): the brand violet. */
  themeColor: BRAND_COLORS.violet,
  /** The installed app's splash colour (manifest `background_color`): the light surface. */
  backgroundColor: BRAND_COLORS.white,
  /** The browser's own chrome on a page (`theme-color` meta): the site is light only. */
  chromeColor: BRAND_COLORS.white,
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
