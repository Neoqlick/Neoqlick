import { Link } from '@/i18n/navigation';
import { BRAND } from '@/lib/brand';
import { NEOQLICK_WORDMARK_PATH } from './neoqlick-wordmark';
import styles from './Logo.module.css';

type LogoProps = {
  /** Locale-aware href (without locale prefix). Omit to render a non-link logo. */
  href?: string;
  size?: 'md' | 'sm';
  /** `auto` follows the theme; `light` is for a band that is dark in both. */
  tone?: 'auto' | 'light';
  /** Accessible name for the link, e.g. "Neoqlick home". */
  label?: string;
  className?: string;
};

/**
 * Neoqlick's logo, concept D "Connection": two overlapping circles and their
 * lens in a 64×64 viewBox, then the outlined wordmark; 221×64 in all. On dark backgrounds (the
 * dark theme, or `tone="light"`) the violet is lavender and the wordmark white: the fills follow
 * `--logo-violet` and `--logo-word`.
 */
export function NeoqlickLogoSvg({
  height,
  tone = 'auto',
  title,
}: {
  height: number;
  tone?: 'auto' | 'light';
  title?: string;
}) {
  const onDark = tone === 'light';
  return (
    <svg
      width={Math.round((height * 221) / 64)}
      height={height}
      viewBox="0 0 221 64"
      role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
      focusable="false"
    >
      <circle
        cx="24"
        cy="32"
        r="18"
        fill={onDark ? '#A78BFA' : '#7C3AED'}
        className={onDark ? undefined : styles.violet}
      />
      <circle cx="40" cy="32" r="18" fill="#FF5A7A" />
      <path
        d="M32 16.1 A18 18 0 0 1 32 47.9 A18 18 0 0 1 32 16.1 Z"
        fill="#2B0F4D"
        stroke="#2B0F4D"
        strokeWidth="0.6"
      />
      <path
        d={NEOQLICK_WORDMARK_PATH}
        fill={onDark ? '#FFFFFF' : '#160F2B'}
        className={onDark ? undefined : styles.word}
      />
    </svg>
  );
}

export function Logo({ href, size = 'md', tone = 'auto', label, className }: LogoProps) {
  const classes = [
    styles.logo,
    size === 'sm' ? styles.sm : '',
    tone === 'light' ? styles.light : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');
  const height = size === 'sm' ? 28 : 38;

  if (!href) {
    return (
      <span className={classes}>
        <NeoqlickLogoSvg height={height} tone={tone} title={BRAND.name} />
      </span>
    );
  }

  return (
    <Link href={href} className={classes} aria-label={label}>
      <NeoqlickLogoSvg height={height} tone={tone} />
    </Link>
  );
}
