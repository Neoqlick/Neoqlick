'use client';

import type { ReactNode } from 'react';
import { useFormStatus } from 'react-dom';
import { buttonClassName, type ButtonSize, type ButtonVariant } from './buttonStyles';

type SubmitButtonProps = {
  children: ReactNode;
  /** Label while the parent form's action is pending. */
  pendingLabel?: ReactNode;
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** The single action of a narrow card: full width under 30 rem only. */
  block?: boolean;
  /** A row of a menu or drawer: full width. */
  menuRow?: boolean;
  /** On a dark surface. */
  onDark?: boolean;
  className?: string;
  name?: string;
  value?: string;
  disabled?: boolean;
  /** A keyboard shortcut finds the button by this (`data-shortcut`). */
  shortcut?: string;
  /** Analytics: a click counts as this event (Umami's `data-umami-event`). */
  trackEvent?: string;
  /** An irreversible action: the browser asks this question first and a "no" sends nothing. */
  confirm?: string;
};

/** Submit button that disables itself and shows `pendingLabel` while its <form> is submitting. */
export function SubmitButton({
  children,
  pendingLabel,
  variant = 'primary',
  size = 'md',
  block = false,
  menuRow = false,
  onDark = false,
  className,
  name,
  value,
  disabled,
  shortcut,
  trackEvent,
  confirm,
}: SubmitButtonProps) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      onClick={(event) => {
        if (confirm && !window.confirm(confirm)) event.preventDefault();
      }}
      name={name}
      value={value}
      data-shortcut={shortcut}
      data-umami-event={trackEvent}
      className={buttonClassName({ variant, size, block, menuRow, onDark, className })}
      disabled={disabled || pending}
      aria-disabled={disabled || pending}
      aria-busy={pending || undefined}
    >
      {pending && pendingLabel ? pendingLabel : children}
    </button>
  );
}
