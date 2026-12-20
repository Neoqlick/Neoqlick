import 'server-only';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ImageResponse } from 'next/og';
import { BRAND_COLORS } from '@/lib/brand';

/** Size social networks expect for a large preview card. */
export const OG_IMAGE_SIZE = { width: 1200, height: 630 };

const COLORS = { white: BRAND_COLORS.white };

/** Neoqlick's card: night, the two circles and its lens, Montserrat. */
const NEOQLICK = {
  night: BRAND_COLORS.night,
  violet: BRAND_COLORS.lavender,
  coral: BRAND_COLORS.coral,
  grape: BRAND_COLORS.grape,
  soft: BRAND_COLORS.mutedOnInk,
};

type FontSpec = { name: string; file: string; weight: 400 | 500 | 700 };

/** Brand fonts (OFL; the sans is a Modified Version, named Neoqlick Sans), as WOFF: the image renderer reads neither WOFF2 nor Google Fonts URLs. */
const FONTS: FontSpec[] = [
  { name: 'Neoqlick Sans', file: 'ibm-plex-sans-latin-400-normal.woff', weight: 400 },
  { name: 'JetBrains Mono', file: 'jetbrains-mono-latin-500-normal.woff', weight: 500 },
  { name: 'Montserrat', file: 'montserrat-latin-700-normal.woff', weight: 700 },
];

let fonts:
  Promise<NonNullable<ConstructorParameters<typeof ImageResponse>[1]>['fonts']> | undefined;

/** Read once per server process; `public/` ships next to the standalone server. */
function loadFonts() {
  fonts ??= Promise.all(
    FONTS.map(async (font) => ({
      name: font.name,
      weight: font.weight,
      style: 'normal' as const,
      data: await readFile(join(process.cwd(), 'public', 'og-fonts', font.file)),
    })),
  );
  return fonts;
}

/** Long titles get a smaller size so that they fit in three lines. */
function titleSize(title: string): number {
  if (title.length <= 40) return 76;
  if (title.length <= 70) return 64;
  if (title.length <= 100) return 54;
  return 46;
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

/**
 * Social preview image for a page without a cover: the brand mark, a small label (`eyebrow`),
 * the title and the host, on the night background.
 */
export async function renderOgImage({
  eyebrow,
  title,
  host,
}: {
  eyebrow: string;
  title: string;
  host: string;
}): Promise<ImageResponse> {
  return renderNeoqlickCard({ eyebrow, text: clip(title, 140), host });
}

async function renderNeoqlickCard({
  eyebrow,
  text,
  host,
}: {
  eyebrow: string;
  text: string;
  host: string;
}): Promise<ImageResponse> {
  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: '64px 72px',
        backgroundColor: NEOQLICK.night,
        color: COLORS.white,
        fontFamily: 'Neoqlick Sans',
        position: 'relative',
      }}
    >
      <svg
        width="560"
        height="320"
        viewBox="0 0 64 64"
        style={{ position: 'absolute', right: -40, bottom: -60, opacity: 0.16 }}
      >
        <circle cx="24" cy="32" r="18" fill={NEOQLICK.violet} />
        <circle cx="40" cy="32" r="18" fill={NEOQLICK.coral} />
      </svg>
      <div style={{ display: 'flex', alignItems: 'center', gap: 18 }}>
        <svg width="64" height="64" viewBox="0 0 64 64">
          <circle cx="24" cy="32" r="18" fill={NEOQLICK.violet} />
          <circle cx="40" cy="32" r="18" fill={NEOQLICK.coral} />
          <path d="M32 16.1 A18 18 0 0 1 32 47.9 A18 18 0 0 1 32 16.1 Z" fill={NEOQLICK.grape} />
        </svg>
        <div style={{ fontFamily: 'Montserrat', fontWeight: 700, fontSize: 40, letterSpacing: -1 }}>
          neoqlick
        </div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 24, maxWidth: 780 }}>
        <div
          style={{
            fontFamily: 'JetBrains Mono',
            fontWeight: 500,
            fontSize: 24,
            letterSpacing: 3,
            textTransform: 'uppercase',
            color: NEOQLICK.violet,
          }}
        >
          {eyebrow}
        </div>
        <div
          style={{
            fontFamily: 'Montserrat',
            fontWeight: 700,
            fontSize: titleSize(text),
            lineHeight: 1.08,
            letterSpacing: -2,
          }}
        >
          {text}
        </div>
      </div>
      <div style={{ display: 'flex', fontSize: 26, color: NEOQLICK.soft }}>{host}</div>
    </div>,
    {
      ...OG_IMAGE_SIZE,
      fonts: await loadFonts(),
      headers: { 'Cache-Control': 'public, max-age=3600' },
    },
  );
}
