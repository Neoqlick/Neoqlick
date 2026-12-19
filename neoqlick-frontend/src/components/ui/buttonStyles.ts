import styles from './Button.module.css';

/**
 * `publish` (coral) is only for the moment of publishing or recording; everything else that is
 * main is `primary` (violet). See "Buttons" in "Brand and tokens" of the architecture.
 */
export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'link' | 'publish';
/** sm 36 px (44 to the touch), md 44 px (the default), lg 52 px (home hero and final band only). */
export type ButtonSize = 'sm' | 'md' | 'lg';

export function buttonClassName({
  variant = 'primary',
  size = 'md',
  block = false,
  menuRow = false,
  onDark = false,
  className,
}: {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** The single action of a narrow card: full width under 30 rem, its own width above. */
  block?: boolean;
  /** A row of a menu or drawer: full width. */
  menuRow?: boolean;
  /** On a dark surface (the Flash viewer and composer, Live). */
  onDark?: boolean;
  className?: string;
}): string {
  return [
    styles.button,
    styles[variant],
    size === 'md' ? '' : styles[size],
    block ? styles.block : '',
    menuRow ? styles.menuRow : '',
    onDark ? styles.onDark : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');
}
