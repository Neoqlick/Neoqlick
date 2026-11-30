import { BrandCircles } from './BrandCircles';
import styles from './LandingArt.module.css';

const HEART = 'M0 9C-15 -2-13 -15-5.5-15C-2.5-15 0-12.5 0-10C0-12.5 2.5-15 5.5-15C13-15 15-2 0 9Z';

/**
 * Swipe's landing: a stack of photo cards (abstract shapes, never a person) and the skip and like
 * buttons. Decorative: no text.
 */
export function SwipeArt() {
  return (
    <svg
      className={styles.art}
      viewBox="0 0 480 420"
      aria-hidden="true"
      focusable="false"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <clipPath id="nq-sw-clip">
          <rect x="125" y="44" width="230" height="290" rx="24" />
        </clipPath>
        <linearGradient id="nq-sw-a" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" style={{ stopColor: 'var(--color-grape)' }} />
          <stop offset="1" style={{ stopColor: 'var(--color-brand)' }} />
        </linearGradient>
        <linearGradient id="nq-sw-b" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" style={{ stopColor: 'var(--color-brand-light)' }} />
          <stop offset="1" style={{ stopColor: 'var(--color-accent)' }} />
        </linearGradient>
        <linearGradient id="nq-sw-c" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" style={{ stopColor: 'var(--color-brand)' }} />
          <stop offset="1" style={{ stopColor: 'var(--color-accent)' }} />
        </linearGradient>
      </defs>
      <BrandCircles />

      <rect
        x="125"
        y="44"
        width="230"
        height="290"
        rx="24"
        fill="url(#nq-sw-a)"
        transform="rotate(-10 240 190)"
      />
      <rect
        x="125"
        y="44"
        width="230"
        height="290"
        rx="24"
        fill="url(#nq-sw-b)"
        transform="rotate(8 240 190)"
      />

      <g className={styles.float}>
        <rect
          x="125"
          y="50"
          width="230"
          height="290"
          rx="24"
          fill="var(--color-ink)"
          fillOpacity="0.12"
        />
        <g clipPath="url(#nq-sw-clip)">
          <rect x="125" y="44" width="230" height="290" fill="url(#nq-sw-c)" />
          <circle cx="205" cy="140" r="78" fill="var(--color-white)" fillOpacity="0.2" />
          <circle cx="278" cy="170" r="78" fill="var(--color-white)" fillOpacity="0.14" />
          <path
            d="M125 232C185 196 240 270 355 214V334H125Z"
            fill="var(--color-grape)"
            fillOpacity="0.5"
          />
          <path
            d="M125 262C190 232 250 292 355 250V334H125Z"
            fill="var(--color-night)"
            fillOpacity="0.5"
          />
          <rect
            x="125"
            y="272"
            width="230"
            height="62"
            fill="var(--color-white)"
            fillOpacity="0.95"
          />
        </g>
        <rect x="145" y="288" width="120" height="12" rx="6" fill="var(--color-ink)" />
        <rect x="145" y="308" width="82" height="9" rx="4.5" fill="var(--color-line-strong)" />
        <g transform="rotate(-12 175 92)">
          <rect
            x="143"
            y="72"
            width="64"
            height="40"
            rx="12"
            fill="var(--color-white)"
            fillOpacity="0.2"
            stroke="var(--color-white)"
            strokeWidth="3"
          />
          <path transform="translate(175 94) scale(0.9)" d={HEART} fill="var(--color-white)" />
        </g>
      </g>

      <circle cx="172" cy="385" r="27" fill="var(--color-ink)" fillOpacity="0.08" />
      <circle
        cx="172"
        cy="382"
        r="27"
        fill="var(--color-white)"
        stroke="var(--color-line-strong)"
        strokeWidth="2"
      />
      <path
        d="M162 372l20 20M182 372l-20 20"
        stroke="var(--color-slate)"
        strokeWidth="4"
        strokeLinecap="round"
      />
      <circle cx="308" cy="382" r="31" fill="var(--color-accent)" />
      <path transform="translate(308 384) scale(1.25)" d={HEART} fill="var(--color-ink)" />
    </svg>
  );
}
