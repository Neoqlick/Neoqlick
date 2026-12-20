import localFont from 'next/font/local';

/*
 * Brand fonts, self-hosted: nothing is requested from a font CDN (the CSP's `font-src` is
 * 'self'). Each file is a variable WOFF2 (OFL, from Fontsource) cut down to what the site draws:
 *  - the characters of the seven languages and of the names members write (Latin-1, œ Œ, the
 *    typographic punctuation, €, ™ and the minus sign in the `latin` file; Latin Extended-A and B
 *    in the `latin-ext` one), and
 *  - the weights the stylesheets use, so the weight axis stops where the CSS does.
 * `src/app/fonts.test.ts` reads the files and fails when a character of a message, or a weight, is
 * outside them. To rebuild a file, subset the Fontsource "latin" and "latin-ext" variable fonts
 * and limit the `wght` axis with fontTools (`pyftsubset`, then `fonttools varLib.instancer`), keep
 * the copyright and licence entries (name IDs 0, 13, 14) and, for IBM Plex Sans, rename the family
 * to "Neoqlick Sans" (name IDs 1, 4, 6, 16, 17 and the instance names): a subset is a Modified Version
 * and may not keep the Reserved Font Name "Plex". The licence texts sit next to the files.
 *
 * Roles: Montserrat for display headings and the wordmark (600 to 800), IBM Plex Sans for body
 * text (400 to 700), JetBrains Mono for code and small labels (400 to 700). Each has a fallback
 * face with the font's own metrics (`size-adjust` and the ascent and descent overrides, from
 * Arial), so the text does not move when the font arrives. Display and body are preloaded
 * (headings and paragraphs are above the fold on every page); the mono labels are small and
 * swap in without a shift, so they are not.
 *
 * Each font is two files under one family name (the constant's own: the CSS variable names it), told apart by `unicode-range` (the loader wants
 * literals, so the ranges are written out; `fonts.test.ts` checks them against the files): `latin`
 * has what nearly every page shows (and is the one preloaded), `latin-ext` the Latin Extended
 * letters of names and places in Polish, Czech, Turkish, Romanian, Hungarian and so on, which the
 * browser downloads only when a page has one of them. What no brand font draws (the arrows ← →,
 * ● ♥ ✕) comes from the system's symbol fonts, a decision listed in the test.
 */
const display = localFont({
  src: '../assets/fonts/montserrat-latin-wght.woff2',
  weight: '600 800',
  variable: '--font-display',
  display: 'swap',
  adjustFontFallback: 'Arial',
  declarations: [
    { prop: 'font-family', value: 'display' },
    {
      prop: 'unicode-range',
      value:
        'U+0020-007E,U+00A0-00AC,U+00AE-00FF,U+0131,U+0152-0153,U+02C6,U+02DA,U+02DC,U+2013-2014,U+2018-201A,U+201C-201E,U+2022,U+2026,U+2039-203A,U+20AC,U+2122,U+2191,U+2193,U+2212',
    },
  ],
});
// Exported only because the loader needs an assigned const: importing this module emits the face.
export const displayExt = localFont({
  src: '../assets/fonts/montserrat-latin-ext-wght.woff2',
  weight: '600 800',
  display: 'swap',
  adjustFontFallback: false,
  preload: false,
  declarations: [
    { prop: 'font-family', value: 'display' },
    {
      prop: 'unicode-range',
      value:
        'U+0100-0130,U+0132-0151,U+0154-0183,U+0186-018C,U+018E-0194,U+0196-01A1,U+01A4-01A6,U+01A9,U+01AC-01B9,U+01C0-01F5,U+01F8-0220,U+0222-0223,U+0226-0233,U+0237,U+023A-023E,U+0241-0251,U+0253-0254,U+0256-0259,U+025B-025C,U+025F-0260,U+0263-0266,U+0268-026C,U+026F,U+0271-0272,U+0274-0275,U+027D-027E,U+0280,U+0283,U+0287-028C,U+028E,U+0292,U+0294-0295,U+0298,U+029D,U+02B0,U+02B7-02BA,U+02BC-02C1,U+02C7-02CC,U+02D7,U+02DD,U+02EC,U+02EE,U+02FB-02FC,U+0300-0301,U+0303-0304,U+0308-0309,U+0323,U+0329,U+1D3A,U+1D43,U+1D49,U+1D4B,U+1D52-1D53,U+1D58,U+1D5B,U+1D7B,U+1D7D-1D7E,U+1D91,U+1DA4,U+1DB6,U+1DBB,U+1DBF,U+1E00-1E9B,U+1E9E,U+1EF2-1EF9,U+2020,U+20A1,U+20A3-20A4,U+20A6-20A7,U+20A9,U+20AB,U+20AD-20AE,U+20B1-20B2,U+20B4-20B5,U+20B8-20BA,U+20BC-20BD,U+20BF,U+2113,U+2C60-2C66,U+2C6D-2C6F,U+2C72-2C73,U+A726-A727,U+A740-A741,U+A789-A78D,U+A792-A793,U+A7A8-A7AB,U+A7AD-A7AE,U+A7B1-A7B9,U+A7C7-A7C8,U+A7CB-A7CD,U+A7DA-A7DC',
    },
  ],
});
const body = localFont({
  src: '../assets/fonts/ibm-plex-sans-latin-wght.woff2',
  weight: '400 700',
  variable: '--font-body',
  display: 'swap',
  adjustFontFallback: 'Arial',
  declarations: [
    { prop: 'font-family', value: 'body' },
    {
      prop: 'unicode-range',
      value:
        'U+0020-007E,U+00A0-00FF,U+0131,U+0152-0153,U+02C6,U+02DA,U+02DC,U+2013-2014,U+2018-201A,U+201C-201E,U+2022,U+2026,U+2039-203A,U+20AC,U+2122,U+2191,U+2193,U+2212',
    },
  ],
});
// Exported only because the loader needs an assigned const: importing this module emits the face.
export const bodyExt = localFont({
  src: '../assets/fonts/ibm-plex-sans-latin-ext-wght.woff2',
  weight: '400 700',
  display: 'swap',
  adjustFontFallback: false,
  preload: false,
  declarations: [
    { prop: 'font-family', value: 'body' },
    {
      prop: 'unicode-range',
      value:
        'U+0100-0130,U+0132-0151,U+0154-017F,U+018F,U+0192,U+01A0-01A1,U+01AF-01B0,U+01CD-01DC,U+01FA-01FF,U+0218-021B,U+0237,U+0259,U+02BC,U+02C7,U+02DD,U+0300-0301,U+0303-0304,U+0308-0309,U+0323,U+1E80-1E85,U+1E9E,U+1EF2-1EF9,U+2020,U+20A1,U+20A4,U+20A6,U+20A8-20AB,U+20AD-20AE,U+20B1-20B2,U+20B4-20B5,U+20B8-20BA,U+20BD,U+20BF,U+2113',
    },
  ],
});
const mono = localFont({
  src: '../assets/fonts/jetbrains-mono-latin-wght.woff2',
  weight: '400 700',
  variable: '--font-mono',
  display: 'swap',
  adjustFontFallback: 'Arial',
  preload: false,
  declarations: [
    { prop: 'font-family', value: 'mono' },
    {
      prop: 'unicode-range',
      value:
        'U+0020-007E,U+00A0-00FF,U+0131,U+0152-0153,U+02C6,U+02DA,U+02DC,U+2013-2014,U+2018-201A,U+201C-201E,U+2022,U+2026,U+2039-203A,U+20AC,U+2122,U+2191,U+2193,U+2212',
    },
  ],
});
// Exported only because the loader needs an assigned const: importing this module emits the face.
export const monoExt = localFont({
  src: '../assets/fonts/jetbrains-mono-latin-ext-wght.woff2',
  weight: '400 700',
  display: 'swap',
  adjustFontFallback: false,
  preload: false,
  declarations: [
    { prop: 'font-family', value: 'mono' },
    {
      prop: 'unicode-range',
      value:
        'U+0100-0130,U+0134-0151,U+0154-017F,U+018F,U+0192,U+01A0-01A1,U+01AF-01B0,U+01CD-01CE,U+01E6-01E7,U+01EA-01EB,U+01F4-01F5,U+01FC-01FF,U+0218-021B,U+0232-0233,U+0237,U+0259,U+02B9-02BA,U+02BC,U+02C7,U+02C9,U+02DD,U+02F3,U+02F7,U+0300-0301,U+0303-0304,U+0308-0309,U+0323,U+1E80-1E85,U+1E9E,U+1EF2-1EF9,U+2020,U+20AB,U+20AE,U+20BD,U+20BF,U+2113',
    },
  ],
});

/** Brand font variables, set on <html> by every document root (locale layout, root 404). */
export const fontVariables = `${display.variable} ${body.variable} ${mono.variable}`;
