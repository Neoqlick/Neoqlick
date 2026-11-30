import { BrandCircles } from './BrandCircles';
import styles from './LandingArt.module.css';

/**
 * Videochat's landing: two call tiles made of abstract shapes (never a person) and the call
 * controls. Decorative: no text.
 */
export function VideochatArt() {
  return (
    <svg
      className={styles.art}
      viewBox="0 0 480 420"
      aria-hidden="true"
      focusable="false"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <clipPath id="nq-vc-clip-a">
          <rect x="30" y="52" width="280" height="250" rx="24" />
        </clipPath>
        <clipPath id="nq-vc-clip-b">
          <rect x="252" y="128" width="198" height="188" rx="24" />
        </clipPath>
        <linearGradient id="nq-vc-a" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" style={{ stopColor: 'var(--color-night)' }} />
          <stop offset="1" style={{ stopColor: 'var(--color-brand)' }} />
        </linearGradient>
        <linearGradient id="nq-vc-b" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" style={{ stopColor: 'var(--color-brand-light)' }} />
          <stop offset="1" style={{ stopColor: 'var(--color-accent)' }} />
        </linearGradient>
      </defs>
      <BrandCircles />

      <rect
        x="30"
        y="58"
        width="280"
        height="250"
        rx="24"
        fill="var(--color-ink)"
        fillOpacity="0.1"
      />
      <g clipPath="url(#nq-vc-clip-a)">
        <rect x="30" y="52" width="280" height="250" fill="url(#nq-vc-a)" />
        <g fill="none" stroke="var(--color-brand-light)" strokeWidth="3">
          <circle className={styles.ring} cx="170" cy="190" r="34" strokeOpacity="0.5" />
          <circle cx="170" cy="190" r="64" strokeOpacity="0.32" />
          <circle cx="170" cy="190" r="96" strokeOpacity="0.2" />
        </g>
        <circle cx="170" cy="190" r="22" fill="var(--color-accent)" fillOpacity="0.85" />
        <path
          d="M30 262C90 236 150 284 230 252C262 240 290 244 310 252V302H30Z"
          fill="var(--color-grape)"
          fillOpacity="0.6"
        />
      </g>
      <rect
        x="46"
        y="68"
        width="82"
        height="28"
        rx="14"
        fill="var(--color-night)"
        fillOpacity="0.6"
      />
      <circle className={styles.live} cx="62" cy="82" r="5" fill="var(--color-success-bg)" />
      <rect
        x="74"
        y="78"
        width="40"
        height="8"
        rx="4"
        fill="var(--color-white)"
        fillOpacity="0.75"
      />

      <rect
        x="252"
        y="134"
        width="198"
        height="188"
        rx="24"
        fill="var(--color-ink)"
        fillOpacity="0.1"
      />
      <g clipPath="url(#nq-vc-clip-b)">
        <rect x="252" y="128" width="198" height="188" fill="url(#nq-vc-b)" />
        <circle cx="332" cy="196" r="52" fill="var(--color-white)" fillOpacity="0.26" />
        <circle cx="384" cy="214" r="52" fill="var(--color-white)" fillOpacity="0.2" />
        <path
          d="M252 278C300 252 350 296 450 262V316H252Z"
          fill="var(--color-grape)"
          fillOpacity="0.5"
        />
      </g>
      <rect
        x="252"
        y="128"
        width="198"
        height="188"
        rx="24"
        fill="none"
        stroke="var(--color-white)"
        strokeWidth="5"
      />

      <rect
        x="104"
        y="342"
        width="272"
        height="64"
        rx="32"
        fill="var(--color-ink)"
        fillOpacity="0.1"
      />
      <rect
        x="104"
        y="338"
        width="272"
        height="64"
        rx="32"
        fill="var(--color-white)"
        stroke="var(--color-line-strong)"
        strokeWidth="2"
      />
      <g fill="var(--color-blush)">
        <circle cx="152" cy="370" r="22" />
        <circle cx="212" cy="370" r="22" />
        <circle cx="272" cy="370" r="22" />
      </g>
      <g
        fill="none"
        stroke="var(--color-ink)"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <rect x="147" y="358" width="10" height="16" rx="5" />
        <path d="M142 371a10 10 0 0 0 20 0M152 381v4" />
        <rect x="202" y="361" width="14" height="18" rx="4" />
        <path d="M216 367l8-4v14l-8-4" />
        <path d="M266 361l11 9-11 9Z" />
      </g>
      <circle cx="332" cy="370" r="24" fill="var(--color-accent)" />
      <path
        transform="translate(332 371)"
        d="M-11 3C-11-4 11-4 11 3L11 5L6 6L5 2C2 1-2 1-5 2L-6 6L-11 5Z"
        fill="var(--color-ink)"
      />
    </svg>
  );
}
