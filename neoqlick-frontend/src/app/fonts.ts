import localFont from 'next/font/local';

/*
 * Brand fonts, self-hosted: nothing is requested from a font CDN (the CSP's `font-src` is
 * 'self'). Each file is a variable WOFF2 (OFL, from Fontsource) cut down to what the site draws:
 *  - the characters of the six languages (Latin-1, œ Œ, the typographic punctuation, €, ™, the
 *    arrows and the minus sign), and
 *  - the weights the stylesheets use, so the weight axis stops where the CSS does.
 * `src/app/fonts.test.ts` reads the files and fails when a character of a message, or a weight, is
 * outside them. To rebuild a file, subset the Fontsource "latin" variable font to those characters
 * and limit the `wght` axis with fontTools (`pyftsubset`, then `fonttools varLib.instancer`).
 *
 * Roles: Montserrat for display headings and the wordmark (600 to 800), IBM Plex Sans for body
 * text (400 to 700), JetBrains Mono for code and small labels (400 to 700). Each has a fallback
 * face with the font's own metrics (`size-adjust` and the ascent and descent overrides, from
 * Arial), so the text does not move when the font arrives. Display and body are preloaded
 * (headings and paragraphs are above the fold on every page); the mono labels are small and
 * swap in without a shift, so they are not.
 */
const display = localFont({
  src: '../assets/fonts/montserrat-latin-wght.woff2',
  weight: '600 800',
  variable: '--font-display',
  display: 'swap',
  adjustFontFallback: 'Arial',
});
const body = localFont({
  src: '../assets/fonts/ibm-plex-sans-latin-wght.woff2',
  weight: '400 700',
  variable: '--font-body',
  display: 'swap',
  adjustFontFallback: 'Arial',
});
const mono = localFont({
  src: '../assets/fonts/jetbrains-mono-latin-wght.woff2',
  weight: '400 700',
  variable: '--font-mono',
  display: 'swap',
  adjustFontFallback: 'Arial',
  preload: false,
});

/** Brand font variables, set on <html> by every document root (locale layout, root 404). */
export const fontVariables = `${display.variable} ${body.variable} ${mono.variable}`;
