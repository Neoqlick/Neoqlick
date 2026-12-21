import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import { controlId } from './controlId';
import styles from './Switch.module.css';

export type SwitchProps = Omit<ComponentPropsWithoutRef<'input'>, 'type' | 'className'> & {
  /** What it switches, for assistive technology (the column and the row say it to the eye). */
  label: string;
  /** A row of its own: the label is seen, at the left, and all the row is the target. */
  row?: boolean;
  /** Why it cannot be changed ("Required"), under a disabled switch and in its description. */
  caption?: ReactNode;
  /** The id of a longer explanation of the reason (one paragraph for many switches). */
  describedBy?: string;
};

/**
 * A checkbox drawn as a switch for a settings matrix: the 44 px square is the label, the accessible
 * name is `label`, and a disabled one shows its `caption`. Hook-free, as the other fields.
 */
export function Switch({ label, row, caption, describedBy, id, ...rest }: SwitchProps) {
  const fieldId = controlId(id, rest.name);
  const captionId = caption ? `${fieldId}-reason` : undefined;
  const description = [captionId, describedBy].filter(Boolean).join(' ') || undefined;
  return (
    <span className={row ? `${styles.cell} ${styles.wide}` : styles.cell}>
      <label className={row ? `${styles.toggle} ${styles.row}` : styles.toggle}>
        <input
          {...rest}
          type="checkbox"
          id={fieldId}
          className={styles.input}
          aria-describedby={description}
        />
        <span className={styles.track} aria-hidden="true" />
        <span className={row ? styles.text : 'visually-hidden'}>{label}</span>
      </label>
      {caption ? (
        <span id={captionId} className={styles.caption}>
          {caption}
        </span>
      ) : null}
    </span>
  );
}
