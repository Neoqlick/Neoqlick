import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import { controlId } from './controlId';
import styles from './ChoiceRow.module.css';

export type ChoiceRowProps = Omit<ComponentPropsWithoutRef<'input'>, 'type' | 'className'> & {
  /** A box (several may be ticked) or a radio (one of the group). */
  kind?: 'checkbox' | 'radio';
  label: ReactNode;
  /** A short line under the row, tied to the control with aria-describedby. */
  hint?: ReactNode;
  /** The refusal under the row; also sets aria-invalid, which is where focus goes after a submit. */
  error?: string;
  /**
   * Long text that belongs to the row (a legal note) collapsed behind a link, with the text of that
   * link. It stays one tap away and is part of the row's description.
   */
  details?: ReactNode;
  detailsLabel?: string;
  className?: string;
};

/**
 * The one checkbox / radio row of every form: the whole row is the label, 44 px high at least,
 * regular weight. Hook-free, so it renders in Server and Client Components alike.
 */
export function ChoiceRow({
  kind = 'checkbox',
  label,
  hint,
  error,
  details,
  detailsLabel,
  className,
  id,
  ...rest
}: ChoiceRowProps) {
  const fieldId = controlId(id, rest.name);
  const describedBy =
    [
      hint ? `${fieldId}-hint` : '',
      details ? `${fieldId}-more` : '',
      error ? `${fieldId}-error` : '',
    ]
      .filter(Boolean)
      .join(' ') || undefined;
  return (
    <div className={[styles.field, className ?? ''].filter(Boolean).join(' ')}>
      <label className={styles.row} htmlFor={fieldId}>
        <input
          {...rest}
          type={kind}
          id={fieldId}
          className={styles.input}
          aria-describedby={describedBy}
          aria-invalid={error ? true : rest['aria-invalid']}
        />
        <span className={styles.text}>{label}</span>
      </label>
      {hint ? (
        <p id={`${fieldId}-hint`} className={styles.hint}>
          {hint}
        </p>
      ) : null}
      {details ? (
        <details className={styles.more}>
          <summary>{detailsLabel}</summary>
          <div id={`${fieldId}-more`}>{details}</div>
        </details>
      ) : null}
      {error ? (
        <p id={`${fieldId}-error`} className={styles.error}>
          {error}
        </p>
      ) : null}
    </div>
  );
}
