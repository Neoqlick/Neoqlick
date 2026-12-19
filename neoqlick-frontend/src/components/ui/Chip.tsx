import type { ComponentPropsWithoutRef } from 'react';
import styles from './Chip.module.css';

type ChipProps = Omit<ComponentPropsWithoutRef<'button'>, 'type' | 'aria-pressed'> & {
  /** Whether the choice is on. */
  pressed: boolean;
  /** On a dark surface (the Flash composer). */
  onDark?: boolean;
};

/**
 * A toggle chip: one choice of a set (a filter), on or off. It is a button for the keyboard and
 * the screen reader (`aria-pressed`), but it is not an action: actions are `Button`.
 */
export function Chip({ pressed, onDark = false, className, children, ...rest }: ChipProps) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      className={[styles.chip, onDark ? styles.onDark : '', className ?? '']
        .filter(Boolean)
        .join(' ')}
      {...rest}
    >
      {children}
    </button>
  );
}
