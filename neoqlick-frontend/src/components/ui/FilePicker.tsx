'use client';

import { useTranslations } from 'next-intl';
import { useId, type ChangeEvent, type ReactNode, type Ref } from 'react';
import { buttonClassName } from './buttonStyles';
import styles from './FilePicker.module.css';

export type FilePickerProps = {
  /** The field's label, as for every field. */
  label: ReactNode;
  accept?: string;
  name?: string;
  id?: string;
  /** Name of the chosen file; the parent keeps it (it also clears it after a send). */
  fileName?: string;
  /** The button's label, when "Choose a file" is too generic ("Choose a photo"). */
  buttonLabel?: string;
  hint?: ReactNode;
  error?: string;
  disabled?: boolean;
  required?: boolean;
  /** The chosen file (undefined when the choice was cleared) and the input, to empty it. */
  onChange?: (file: File | undefined, input: HTMLInputElement) => void;
  inputRef?: Ref<HTMLInputElement>;
  /** Ids of other descriptions of the field (a note on what is being replaced). */
  describedBy?: string;
  className?: string;
};

/**
 * The one file input of the forms: a visible `secondary` button that opens the picker and the name
 * of the chosen file next to it, in the page's language. The native input stays in the page (hidden
 * visually, focusable, labelled), so forms, keyboards and assistive technology work as with any
 * input. The Flash composer and the verification panel have their own pickers.
 */
export function FilePicker({
  label,
  accept,
  name,
  id,
  fileName,
  buttonLabel,
  hint,
  error,
  disabled,
  required,
  onChange,
  inputRef,
  describedBy,
  className,
}: FilePickerProps) {
  const t = useTranslations('Common');
  const generated = useId();
  const fieldId = id ?? `file-${generated.replace(/:/g, '')}`;
  const ids = [
    `${fieldId}-name`,
    hint ? `${fieldId}-hint` : '',
    error ? `${fieldId}-error` : '',
    describedBy ?? '',
  ]
    .filter(Boolean)
    .join(' ');
  function change(event: ChangeEvent<HTMLInputElement>) {
    onChange?.(event.target.files?.[0], event.target);
  }
  return (
    <div className={[styles.field, className ?? ''].filter(Boolean).join(' ')}>
      <label htmlFor={fieldId} className={styles.label}>
        {label}
      </label>
      <div className={styles.row}>
        <input
          ref={inputRef}
          id={fieldId}
          name={name}
          type="file"
          accept={accept}
          disabled={disabled}
          required={required}
          onChange={change}
          aria-describedby={ids}
          aria-invalid={error ? true : undefined}
          className={`visually-hidden ${styles.input}`}
        />
        {/* The pointer's way in; a keyboard or screen reader lands on the input itself. */}
        <button
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          className={buttonClassName({ variant: 'secondary', className: styles.button })}
          disabled={disabled}
          onClick={() => document.getElementById(fieldId)?.click()}
        >
          {fileName ? t('changeFile') : (buttonLabel ?? t('chooseFile'))}
        </button>
        <span
          id={`${fieldId}-name`}
          className={`${styles.name} ${fileName ? '' : styles.empty}`}
          aria-live="polite"
        >
          {fileName || t('noFileChosen')}
        </span>
      </div>
      {hint ? (
        <p id={`${fieldId}-hint`} className={styles.hint}>
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${fieldId}-error`} className={styles.error}>
          {error}
        </p>
      ) : null}
    </div>
  );
}
