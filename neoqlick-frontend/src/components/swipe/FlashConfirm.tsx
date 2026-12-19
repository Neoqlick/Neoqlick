'use client';

import { useActionState, useEffect, useRef } from 'react';
import { Alert } from '@/components/ui/Alert';
import { buttonClassName } from '@/components/ui/buttonStyles';
import { initialFormState, type FormState } from '@/lib/forms';
import styles from './Flash.module.css';

type FlashConfirmProps = {
  /** The button that opens the question. */
  trigger: string;
  /** Names what the trigger is for when several of them share a page ("Block @ana"). */
  triggerLabel?: string;
  question: string;
  confirm: string;
  pending: string;
  cancel: string;
  /** The Server Action (bound to what it acts on): it runs with or without JavaScript. */
  action: (previous: FormState, formData: FormData) => Promise<FormState>;
  /** The question is a warning (delete, block). */
  danger?: boolean;
  /** The person confirmed: the answer is on its way. */
  onSubmit?: () => void;
  /** The action worked. */
  onDone?: () => void;
  /** The action was refused. */
  onError?: () => void;
};

/**
 * "Are you sure?" for something that cannot be undone, without a script: a native `<details>`
 * whose panel holds the question and the form that does it, so it opens, confirms and cancels by
 * keyboard and also with JavaScript off. With JavaScript, opening it moves the focus to the
 * question, and Cancel and Escape take it back to the button that opened it.
 */
export function FlashConfirm({
  trigger,
  triggerLabel,
  question,
  confirm,
  pending,
  cancel,
  action,
  danger = true,
  onSubmit,
  onDone,
  onError,
}: FlashConfirmProps) {
  const details = useRef<HTMLDetailsElement>(null);
  const summary = useRef<HTMLElement>(null);
  const text = useRef<HTMLParagraphElement>(null);
  const [state, run, isPending] = useActionState(action, initialFormState);
  const latest = useRef({ onDone, onError });
  useEffect(() => {
    latest.current = { onDone, onError };
  });
  useEffect(() => {
    if (state.status === 'success') latest.current.onDone?.();
    if (state.status === 'error') latest.current.onError?.();
  }, [state]);

  function close() {
    if (details.current) details.current.open = false;
    summary.current?.focus();
  }
  const closing = useRef(close);
  useEffect(() => {
    closing.current = close;
  });
  // Escape closes it from anywhere inside, and the focus goes back to the button that opened it.
  useEffect(() => {
    const element = details.current;
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape' || !element?.open) return;
      event.stopPropagation();
      closing.current();
    }
    element?.addEventListener('keydown', onKey);
    return () => element?.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className={styles.confirmWrap}>
      <details
        ref={details}
        className={styles.confirm}
        onToggle={(event) => {
          if (event.currentTarget.open) text.current?.focus();
        }}
      >
        <summary
          ref={summary}
          className={buttonClassName({ variant: danger ? 'secondary' : 'ghost', size: 'sm' })}
          aria-label={triggerLabel}
        >
          {trigger}
        </summary>
        <form action={run} onSubmit={onSubmit} className={styles.confirmPanel}>
          <p ref={text} tabIndex={-1} className={styles.confirmText}>
            {question}
          </p>
          <div className={styles.row}>
            <button
              type="submit"
              className={buttonClassName({ variant: danger ? 'danger' : 'primary', size: 'sm' })}
              disabled={isPending}
              aria-disabled={isPending}
            >
              {isPending ? pending : confirm}
            </button>
            <button
              type="button"
              className={buttonClassName({ variant: 'ghost', size: 'sm' })}
              onClick={close}
            >
              {cancel}
            </button>
          </div>
        </form>
      </details>
      {/* Rendered outside <details> so an error is visible even without JavaScript. */}
      {state.status === 'error' && state.message ? (
        <Alert tone="error">{state.message}</Alert>
      ) : null}
    </div>
  );
}
