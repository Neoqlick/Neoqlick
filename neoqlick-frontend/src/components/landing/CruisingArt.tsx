import { BrandCircles } from './BrandCircles';
import styles from './LandingArt.module.css';

const PIN = 'M0 -24C-13 -24 -19 -14 -19 -7C-19 6 0 22 0 22C0 22 19 6 19 -7C19 -14 13 -24 0 -24Z';
const STAR = 'M0-7L2-2.2L7-2L3.1 1.2L4.3 6L0 3.3L-4.3 6L-3.1 1.2L-7-2L-2-2.2Z';

/**
 * Cruising's landing: a stylised map with grouped pins and a place card. Decorative (the page's
 * text says everything): no text, no people.
 */
export function CruisingArt() {
  return (
    <svg
      className={styles.art}
      viewBox="0 0 480 420"
      aria-hidden="true"
      focusable="false"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <clipPath id="nq-cr-clip">
          <rect x="48" y="48" width="384" height="324" rx="24" />
        </clipPath>
        <linearGradient id="nq-cr-thumb" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" style={{ stopColor: 'var(--color-brand)' }} />
          <stop offset="1" style={{ stopColor: 'var(--color-accent)' }} />
        </linearGradient>
      </defs>
      <BrandCircles />

      <rect
        x="48"
        y="54"
        width="384"
        height="324"
        rx="24"
        fill="var(--color-ink)"
        fillOpacity="0.08"
      />
      <rect x="48" y="48" width="384" height="324" rx="24" fill="var(--surface-soft)" />
      <g clipPath="url(#nq-cr-clip)">
        <path
          d="M300 48C330 90 400 100 432 96V48Z M48 250C96 232 140 270 170 372H48Z"
          fill="var(--info-bg)"
        />
        <path
          d="M170 120C210 96 262 110 270 150C278 190 230 206 196 190C160 172 140 140 170 120Z"
          fill="var(--success-bg)"
        />
        <g fill="none" stroke="var(--art-road)" strokeLinecap="round">
          <path d="M40 150C140 170 220 120 440 190" strokeWidth="12" />
          <path d="M250 40C240 160 300 250 280 380" strokeWidth="12" />
          <path d="M60 330C160 290 260 330 440 280" strokeWidth="8" />
          <path d="M120 40L180 380M380 40L350 380" strokeWidth="5" />
        </g>
      </g>

      <rect x="72" y="70" width="256" height="40" rx="20" fill="var(--surface-raised)" />
      <circle cx="96" cy="90" r="7" fill="none" stroke="var(--text-muted)" strokeWidth="2.5" />
      <path d="M101 95l6 6" stroke="var(--text-muted)" strokeWidth="2.5" strokeLinecap="round" />
      <rect x="120" y="85" width="120" height="10" rx="5" fill="var(--line-strong)" />
      <circle cx="398" cy="90" r="20" fill="var(--surface-raised)" />
      <g fill="none" stroke="var(--link-strong)" strokeWidth="2.5" strokeLinecap="round">
        <circle cx="398" cy="90" r="6" />
        <path d="M398 76v5M398 99v5M384 90h5M407 90h5" />
      </g>

      {/* Grouped places: a button holding several places, here three and two. */}
      <g transform="translate(142 196)">
        <circle className={styles.pulse} r="32" fill="var(--color-brand)" fillOpacity="0.2" />
        <circle r="23" fill="var(--color-brand)" stroke="var(--surface-raised)" strokeWidth="4" />
        <g fill="var(--color-white)">
          <circle cx="-7" cy="3" r="3.5" />
          <circle cx="7" cy="3" r="3.5" />
          <circle cx="0" cy="-7" r="3.5" />
        </g>
      </g>
      <g transform="translate(340 168)">
        <circle r="17" fill="var(--color-accent)" stroke="var(--surface-raised)" strokeWidth="4" />
        <g fill="var(--color-ink)">
          <circle cx="-5" cy="0" r="3" />
          <circle cx="5" cy="0" r="3" />
        </g>
      </g>
      <g transform="translate(236 168)">
        <path
          d={PIN}
          fill="var(--color-brand-dark)"
          stroke="var(--surface-raised)"
          strokeWidth="3"
        />
        <circle cy="-8" r="6" fill="var(--color-white)" />
      </g>
      <g transform="translate(302 238)">
        <path d={PIN} fill="var(--color-accent)" stroke="var(--surface-raised)" strokeWidth="3" />
        <circle cy="-8" r="6" fill="var(--color-ink)" />
      </g>
      <g transform="translate(396 232) scale(0.8)">
        <path d={PIN} fill="var(--color-brand)" stroke="var(--surface-raised)" strokeWidth="3.5" />
        <circle cy="-8" r="6" fill="var(--color-white)" />
      </g>

      <rect
        x="72"
        y="278"
        width="268"
        height="84"
        rx="18"
        fill="var(--color-ink)"
        fillOpacity="0.1"
      />
      <rect x="72" y="272" width="268" height="84" rx="18" fill="var(--surface-raised)" />
      <rect x="84" y="284" width="60" height="60" rx="12" fill="url(#nq-cr-thumb)" />
      <circle cx="105" cy="314" r="14" fill="var(--color-white)" fillOpacity="0.45" />
      <circle cx="123" cy="314" r="14" fill="var(--color-white)" fillOpacity="0.45" />
      <rect x="158" y="288" width="128" height="11" rx="5.5" fill="var(--text)" />
      <rect x="158" y="307" width="92" height="9" rx="4.5" fill="var(--line-strong)" />
      <g transform="translate(165 332)">
        {[0, 17, 34, 51].map((x) => (
          <path key={x} transform={`translate(${x} 0)`} d={STAR} fill="var(--accent-text)" />
        ))}
        <path transform="translate(68 0)" d={STAR} fill="var(--line-strong)" />
      </g>
    </svg>
  );
}
